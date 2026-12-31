package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

type CryptoIdentity struct {
	AuthSub            string
	PublicIdentityJSON string
	Fingerprint        string
	Suite              string
	CreatedAt          int64
}

type CryptoBackup struct {
	AuthSub             string
	IdentityFingerprint string
	Suite               string
	KDF                 string
	KDFIterations       int
	Salt                string
	Nonce               string
	Ciphertext          string
	Version             int
	UpdatedAt           int64
	ExpectedVersion     int
}

const cryptoIdentityColumns = `auth_sub, public_identity_json, fingerprint, suite,
	EXTRACT(EPOCH FROM created_at)::bigint`

const cryptoBackupColumns = `auth_sub, identity_fingerprint, suite, kdf, kdf_iterations,
	salt, nonce, ciphertext, version, EXTRACT(EPOCH FROM updated_at)::bigint`

func scanCryptoIdentity(row interface{ Scan(...any) error }) (CryptoIdentity, error) {
	var v CryptoIdentity
	err := row.Scan(&v.AuthSub, &v.PublicIdentityJSON, &v.Fingerprint, &v.Suite, &v.CreatedAt)
	return v, err
}

func scanCryptoBackup(row interface{ Scan(...any) error }) (CryptoBackup, error) {
	var v CryptoBackup
	err := row.Scan(&v.AuthSub, &v.IdentityFingerprint, &v.Suite, &v.KDF, &v.KDFIterations,
		&v.Salt, &v.Nonce, &v.Ciphertext, &v.Version, &v.UpdatedAt)
	return v, err
}

func (s *Store) CryptoIdentity(ctx context.Context, authSub string) (*CryptoIdentity, error) {
	if err := assertVisibleRef(authSub, "auth subject"); err != nil {
		return nil, err
	}
	v, err := scanCryptoIdentity(s.db.QueryRowContext(ctx,
		`SELECT `+cryptoIdentityColumns+`
		 FROM message_crypto_identities WHERE auth_sub = $1`, authSub))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

// CreateCryptoIdentity creates an identity only when none exists. If one
// already exists it returns the existing identity together with ErrConflict.
func (s *Store) CreateCryptoIdentity(ctx context.Context, v CryptoIdentity) (CryptoIdentity, error) {
	if err := assertVisibleRef(v.AuthSub, "auth subject"); err != nil {
		return CryptoIdentity{}, err
	}
	normalized, err := NormalizePublicIdentity(v.PublicIdentityJSON, v.Fingerprint, v.Fingerprint != "")
	if err != nil {
		return CryptoIdentity{}, err
	}
	now, err := nowOr(v.CreatedAt)
	if err != nil {
		return CryptoIdentity{}, err
	}
	var created CryptoIdentity
	conflict := false
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		var createdAt int64
		err := tx.QueryRowContext(ctx,
			`INSERT INTO message_crypto_identities (auth_sub, public_identity_json, fingerprint, suite, created_at)
			 VALUES ($1, $2, $3, $4, to_timestamp($5))
			 ON CONFLICT (auth_sub) DO NOTHING
			 RETURNING EXTRACT(EPOCH FROM created_at)::bigint`,
			v.AuthSub, normalized.PublicIdentityJSON, normalized.Fingerprint, normalized.Suite, now).Scan(&createdAt)
		if err == nil {
			created = CryptoIdentity{
				AuthSub: v.AuthSub, PublicIdentityJSON: normalized.PublicIdentityJSON,
				Fingerprint: normalized.Fingerprint, Suite: normalized.Suite, CreatedAt: createdAt,
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		existing, err := scanCryptoIdentity(tx.QueryRowContext(ctx,
			`SELECT `+cryptoIdentityColumns+`
			 FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`, v.AuthSub))
		if err != nil {
			return err
		}
		created = existing
		conflict = true
		return nil
	})
	if err != nil {
		return CryptoIdentity{}, err
	}
	if conflict {
		return created, ErrConflict
	}
	return created, nil
}

func (s *Store) CryptoBackup(ctx context.Context, authSub string) (*CryptoBackup, error) {
	if err := assertVisibleRef(authSub, "auth subject"); err != nil {
		return nil, err
	}
	v, err := scanCryptoBackup(s.db.QueryRowContext(ctx,
		`SELECT `+cryptoBackupColumns+`
		 FROM message_crypto_backups WHERE auth_sub = $1`, authSub))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

// CryptoReadiness reports whether the identity and matching backup are ready.
func (s *Store) CryptoReadiness(ctx context.Context, authSub string) (identity *CryptoIdentity, backup *CryptoBackup, ready bool, err error) {
	identity, err = s.CryptoIdentity(ctx, authSub)
	if err != nil {
		return nil, nil, false, err
	}
	backup, err = s.CryptoBackup(ctx, authSub)
	if err != nil {
		return nil, nil, false, err
	}
	ready = identity != nil && backup != nil && backup.IdentityFingerprint == identity.Fingerprint
	return identity, backup, ready, nil
}

func validateBackupMetadata(authSub, fingerprint, kdf string, iterations int, salt, nonce, ciphertext string, version int) (messages.BackupMetadata, error) {
	input := map[string]any{
		"authSub": authSub, "identityFingerprint": fingerprint, "suite": messages.E2EESuite,
		"kdf": kdf, "kdfIterations": iterations, "salt": salt, "nonce": nonce,
		"ciphertext": ciphertext, "version": version,
	}
	meta, err := messages.ValidateBackupMetadata(input)
	if err != nil {
		return messages.BackupMetadata{}, cryptoErr("invalid_input", err.Error())
	}
	return meta, nil
}

// CreateInitialCryptoBackup requires an existing identity and creates version 1.
// On existing backup it returns the existing row with ErrConflict.
func (s *Store) CreateInitialCryptoBackup(ctx context.Context, v CryptoBackup) (CryptoBackup, error) {
	if err := assertVisibleRef(v.AuthSub, "auth subject"); err != nil {
		return CryptoBackup{}, err
	}
	now, err := nowOr(v.UpdatedAt)
	if err != nil {
		return CryptoBackup{}, err
	}
	var row CryptoBackup
	conflict := false
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		var identityFingerprint string
		err := tx.QueryRowContext(ctx,
			`SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`, v.AuthSub).
			Scan(&identityFingerprint)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrIdentityMissing
		}
		if err != nil {
			return err
		}
		if v.IdentityFingerprint != "" && v.IdentityFingerprint != identityFingerprint {
			return ErrFingerprintMismatch
		}
		meta, err := validateBackupMetadata(v.AuthSub, identityFingerprint, v.KDF, v.KDFIterations, v.Salt, v.Nonce, v.Ciphertext, 1)
		if err != nil {
			return err
		}
		var updatedAt int64
		err = tx.QueryRowContext(ctx,
			`INSERT INTO message_crypto_backups
			 (auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce, ciphertext, version, updated_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, to_timestamp($9))
			 ON CONFLICT (auth_sub) DO NOTHING
			 RETURNING EXTRACT(EPOCH FROM updated_at)::bigint`,
			v.AuthSub, identityFingerprint, meta.Suite, meta.KDF, meta.KDFIterations,
			meta.Salt, meta.Nonce, meta.Ciphertext, now).Scan(&updatedAt)
		if err == nil {
			row = CryptoBackup{
				AuthSub: v.AuthSub, IdentityFingerprint: identityFingerprint, Suite: meta.Suite, KDF: meta.KDF,
				KDFIterations: meta.KDFIterations, Salt: meta.Salt, Nonce: meta.Nonce,
				Ciphertext: meta.Ciphertext, Version: 1, UpdatedAt: updatedAt,
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		existing, err := scanCryptoBackup(tx.QueryRowContext(ctx,
			`SELECT `+cryptoBackupColumns+`
			 FROM message_crypto_backups WHERE auth_sub = $1 FOR UPDATE`, v.AuthSub))
		if err != nil {
			return err
		}
		row = existing
		conflict = true
		return nil
	})
	if err != nil {
		return CryptoBackup{}, err
	}
	if conflict {
		return row, ErrConflict
	}
	return row, nil
}

// UpdateCryptoBackup performs monotonic CAS on ExpectedVersion. It returns true
// when updated and false on conflict (missing backup or version mismatch).
func (s *Store) UpdateCryptoBackup(ctx context.Context, v CryptoBackup) (bool, error) {
	if err := assertVisibleRef(v.AuthSub, "auth subject"); err != nil {
		return false, err
	}
	expected := v.ExpectedVersion
	if expected == 0 {
		expected = v.Version - 1
	}
	if expected < 1 {
		return false, cryptoErr("invalid_input", "invalid expected backup version")
	}
	now, err := nowOr(v.UpdatedAt)
	if err != nil {
		return false, err
	}
	nextVersion := expected + 1
	var updated bool
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		var identityFingerprint string
		err := tx.QueryRowContext(ctx,
			`SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`, v.AuthSub).
			Scan(&identityFingerprint)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrIdentityMissing
		}
		if err != nil {
			return err
		}
		if v.IdentityFingerprint != "" && v.IdentityFingerprint != identityFingerprint {
			return ErrFingerprintMismatch
		}
		meta, err := validateBackupMetadata(v.AuthSub, identityFingerprint, v.KDF, v.KDFIterations, v.Salt, v.Nonce, v.Ciphertext, nextVersion)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx,
			`UPDATE message_crypto_backups
			 SET identity_fingerprint = $1, suite = $2, kdf = $3, kdf_iterations = $4,
			     salt = $5, nonce = $6, ciphertext = $7, version = $8, updated_at = to_timestamp($9)
			 WHERE auth_sub = $10 AND version = $11`,
			identityFingerprint, meta.Suite, meta.KDF, meta.KDFIterations, meta.Salt, meta.Nonce,
			meta.Ciphertext, nextVersion, now, v.AuthSub, expected)
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		updated = n > 0
		return nil
	})
	if err != nil {
		return false, err
	}
	return updated, nil
}

// ResetCryptoIdentity atomically CAS-replaces identity/backup, deletes only
// wraps where the caller is the recipient, and clears the caller's prepared sends.
func (s *Store) ResetCryptoIdentity(ctx context.Context, input ResetCryptoIdentityInput) (ResetCryptoIdentityResult, error) {
	if err := assertVisibleRef(input.AuthSub, "auth subject"); err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	if !messages.FingerprintPattern.MatchString(input.ExpectedFingerprint) {
		return ResetCryptoIdentityResult{}, cryptoErr("invalid_input", "invalid expected fingerprint")
	}
	if input.ExpectedBackupVersion < 1 {
		return ResetCryptoIdentityResult{}, cryptoErr("invalid_input", "invalid expected backup version")
	}
	normalized, err := NormalizePublicIdentity(input.PublicIdentityJSON, input.Fingerprint, input.FingerprintPresent || input.Fingerprint != "")
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	nextVersion := input.ExpectedBackupVersion + 1
	meta, err := validateBackupMetadata(input.AuthSub, normalized.Fingerprint, input.KDF, input.KDFIterations, input.Salt, input.Nonce, input.Ciphertext, nextVersion)
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	now, err := nowOr(input.Now)
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	var result ResetCryptoIdentityResult
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		identity, identityErr := scanCryptoIdentity(tx.QueryRowContext(ctx,
			`SELECT `+cryptoIdentityColumns+`
			 FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`, input.AuthSub))
		identityExists := identityErr == nil
		if identityErr != nil && !errors.Is(identityErr, sql.ErrNoRows) {
			return fmt.Errorf("read identity: %w", identityErr)
		}
		backup, backupErr := scanCryptoBackup(tx.QueryRowContext(ctx,
			`SELECT `+cryptoBackupColumns+`
			 FROM message_crypto_backups WHERE auth_sub = $1 FOR UPDATE`, input.AuthSub))
		backupExists := backupErr == nil
		if backupErr != nil && !errors.Is(backupErr, sql.ErrNoRows) {
			return fmt.Errorf("read backup: %w", backupErr)
		}
		if !identityExists || !backupExists || identity.Fingerprint != input.ExpectedFingerprint || backup.Version != input.ExpectedBackupVersion {
			result = ResetCryptoIdentityResult{Status: "conflict"}
			if identityExists {
				fp := identity.Fingerprint
				result.CurrentFingerprint = &fp
			}
			if backupExists {
				v := backup.Version
				result.CurrentBackupVersion = &v
			}
			return nil
		}
		newIdentity := CryptoIdentity{
			AuthSub: input.AuthSub, PublicIdentityJSON: normalized.PublicIdentityJSON,
			Fingerprint: normalized.Fingerprint, Suite: normalized.Suite, CreatedAt: now,
		}
		newBackup := CryptoBackup{
			AuthSub: input.AuthSub, IdentityFingerprint: normalized.Fingerprint, Suite: meta.Suite,
			KDF: meta.KDF, KDFIterations: meta.KDFIterations, Salt: meta.Salt, Nonce: meta.Nonce,
			Ciphertext: meta.Ciphertext, Version: nextVersion, UpdatedAt: now,
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE message_crypto_identities
			 SET public_identity_json = $1, fingerprint = $2, suite = $3, created_at = to_timestamp($4)
			 WHERE auth_sub = $5`,
			newIdentity.PublicIdentityJSON, newIdentity.Fingerprint, newIdentity.Suite, now, input.AuthSub); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE message_crypto_backups
			 SET identity_fingerprint = $1, suite = $2, kdf = $3, kdf_iterations = $4,
			     salt = $5, nonce = $6, ciphertext = $7, version = $8, updated_at = to_timestamp($9)
			 WHERE auth_sub = $10`,
			newBackup.IdentityFingerprint, newBackup.Suite, newBackup.KDF, newBackup.KDFIterations,
			newBackup.Salt, newBackup.Nonce, newBackup.Ciphertext, newBackup.Version, now, input.AuthSub); err != nil {
			return err
		}
		deleted, err := tx.ExecContext(ctx,
			"DELETE FROM message_crypto_group_wraps WHERE recipient_auth_sub = $1", input.AuthSub)
		if err != nil {
			return err
		}
		deletedWraps, _ := deleted.RowsAffected()
		if _, err := tx.ExecContext(ctx,
			"DELETE FROM message_prepared_sends WHERE auth_sub = $1", input.AuthSub); err != nil {
			return err
		}
		result = ResetCryptoIdentityResult{
			Status: "reset", Identity: newIdentity, Backup: newBackup, DeletedWraps: deletedWraps,
		}
		return nil
	})
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	return result, nil
}
