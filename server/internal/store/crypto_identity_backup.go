package store

import (
	"context"
	"database/sql"
	"fmt"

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

func (s *Store) CryptoIdentity(ctx context.Context, authSub string) (*CryptoIdentity, error) {
	if err := assertVisibleRef(authSub, "auth subject"); err != nil {
		return nil, err
	}
	var v CryptoIdentity
	err := s.db.QueryRowContext(ctx,
		`SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
		 FROM message_crypto_identities WHERE auth_sub = ?`, authSub).
		Scan(&v.AuthSub, &v.PublicIdentityJSON, &v.Fingerprint, &v.Suite, &v.CreatedAt)
	if err == sql.ErrNoRows {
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
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CryptoIdentity{}, err
	}
	defer tx.Rollback()
	var existing CryptoIdentity
	err = tx.QueryRowContext(ctx,
		`SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
		 FROM message_crypto_identities WHERE auth_sub = ?`, v.AuthSub).
		Scan(&existing.AuthSub, &existing.PublicIdentityJSON, &existing.Fingerprint, &existing.Suite, &existing.CreatedAt)
	if err == nil {
		return existing, ErrConflict
	}
	if err != sql.ErrNoRows {
		return CryptoIdentity{}, err
	}
	newRow := CryptoIdentity{
		AuthSub: v.AuthSub, PublicIdentityJSON: normalized.PublicIdentityJSON,
		Fingerprint: normalized.Fingerprint, Suite: normalized.Suite, CreatedAt: now,
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_crypto_identities (auth_sub, public_identity_json, fingerprint, suite, created_at)
		 VALUES (?, ?, ?, ?, ?)`,
		newRow.AuthSub, newRow.PublicIdentityJSON, newRow.Fingerprint, newRow.Suite, newRow.CreatedAt); err != nil {
		return CryptoIdentity{}, err
	}
	if err := tx.Commit(); err != nil {
		return CryptoIdentity{}, err
	}
	return newRow, nil
}

func (s *Store) CryptoBackup(ctx context.Context, authSub string) (*CryptoBackup, error) {
	if err := assertVisibleRef(authSub, "auth subject"); err != nil {
		return nil, err
	}
	var v CryptoBackup
	err := s.db.QueryRowContext(ctx,
		`SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce,
		        ciphertext, version, updated_at
		 FROM message_crypto_backups WHERE auth_sub = ?`, authSub).
		Scan(&v.AuthSub, &v.IdentityFingerprint, &v.Suite, &v.KDF, &v.KDFIterations,
			&v.Salt, &v.Nonce, &v.Ciphertext, &v.Version, &v.UpdatedAt)
	if err == sql.ErrNoRows {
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
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return CryptoBackup{}, err
	}
	defer tx.Rollback()
	var identityFingerprint string
	err = tx.QueryRowContext(ctx, `SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`, v.AuthSub).Scan(&identityFingerprint)
	if err == sql.ErrNoRows {
		return CryptoBackup{}, ErrIdentityMissing
	}
	if err != nil {
		return CryptoBackup{}, err
	}
	if v.IdentityFingerprint != "" && v.IdentityFingerprint != identityFingerprint {
		return CryptoBackup{}, ErrFingerprintMismatch
	}
	meta, err := validateBackupMetadata(v.AuthSub, identityFingerprint, v.KDF, v.KDFIterations, v.Salt, v.Nonce, v.Ciphertext, 1)
	if err != nil {
		return CryptoBackup{}, err
	}
	var existing CryptoBackup
	err = tx.QueryRowContext(ctx,
		`SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce,
		        ciphertext, version, updated_at
		 FROM message_crypto_backups WHERE auth_sub = ?`, v.AuthSub).
		Scan(&existing.AuthSub, &existing.IdentityFingerprint, &existing.Suite, &existing.KDF,
			&existing.KDFIterations, &existing.Salt, &existing.Nonce, &existing.Ciphertext,
			&existing.Version, &existing.UpdatedAt)
	if err == nil {
		return existing, ErrConflict
	}
	if err != sql.ErrNoRows {
		return CryptoBackup{}, err
	}
	row := CryptoBackup{
		AuthSub: v.AuthSub, IdentityFingerprint: identityFingerprint, Suite: meta.Suite, KDF: meta.KDF,
		KDFIterations: meta.KDFIterations, Salt: meta.Salt, Nonce: meta.Nonce,
		Ciphertext: meta.Ciphertext, Version: 1, UpdatedAt: now,
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_crypto_backups
		 (auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce, ciphertext, version, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		row.AuthSub, row.IdentityFingerprint, row.Suite, row.KDF, row.KDFIterations, row.Salt,
		row.Nonce, row.Ciphertext, row.Version, row.UpdatedAt); err != nil {
		return CryptoBackup{}, err
	}
	if err := tx.Commit(); err != nil {
		return CryptoBackup{}, err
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
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var identityFingerprint string
	err = tx.QueryRowContext(ctx, `SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`, v.AuthSub).Scan(&identityFingerprint)
	if err == sql.ErrNoRows {
		return false, ErrIdentityMissing
	}
	if err != nil {
		return false, err
	}
	if v.IdentityFingerprint != "" && v.IdentityFingerprint != identityFingerprint {
		return false, ErrFingerprintMismatch
	}
	nextVersion := expected + 1
	meta, err := validateBackupMetadata(v.AuthSub, identityFingerprint, v.KDF, v.KDFIterations, v.Salt, v.Nonce, v.Ciphertext, nextVersion)
	if err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx,
		`UPDATE message_crypto_backups
		 SET identity_fingerprint = ?, suite = ?, kdf = ?, kdf_iterations = ?,
		     salt = ?, nonce = ?, ciphertext = ?, version = ?, updated_at = ?
		 WHERE auth_sub = ? AND version = ?`,
		identityFingerprint, meta.Suite, meta.KDF, meta.KDFIterations, meta.Salt, meta.Nonce,
		meta.Ciphertext, nextVersion, now, v.AuthSub, expected)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		_ = tx.Rollback()
		return false, nil
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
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
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	defer tx.Rollback()
	var identity CryptoIdentity
	identityErr := tx.QueryRowContext(ctx,
		`SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
		 FROM message_crypto_identities WHERE auth_sub = ?`, input.AuthSub).
		Scan(&identity.AuthSub, &identity.PublicIdentityJSON, &identity.Fingerprint, &identity.Suite, &identity.CreatedAt)
	var backup CryptoBackup
	backupErr := tx.QueryRowContext(ctx,
		`SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt, nonce,
		        ciphertext, version, updated_at
		 FROM message_crypto_backups WHERE auth_sub = ?`, input.AuthSub).
		Scan(&backup.AuthSub, &backup.IdentityFingerprint, &backup.Suite, &backup.KDF,
			&backup.KDFIterations, &backup.Salt, &backup.Nonce, &backup.Ciphertext,
			&backup.Version, &backup.UpdatedAt)
	identityExists := identityErr == nil
	backupExists := backupErr == nil
	if (identityErr != nil && identityErr != sql.ErrNoRows) || (backupErr != nil && backupErr != sql.ErrNoRows) {
		return ResetCryptoIdentityResult{}, fmt.Errorf("read identity/backup: %w", firstErr(identityErr, backupErr))
	}
	if !identityExists || !backupExists || identity.Fingerprint != input.ExpectedFingerprint || backup.Version != input.ExpectedBackupVersion {
		res := ResetCryptoIdentityResult{Status: "conflict"}
		if identityExists {
			fp := identity.Fingerprint
			res.CurrentFingerprint = &fp
		}
		if backupExists {
			v := backup.Version
			res.CurrentBackupVersion = &v
		}
		return res, nil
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
		`UPDATE message_crypto_identities SET public_identity_json = ?, fingerprint = ?, suite = ?, created_at = ? WHERE auth_sub = ?`,
		newIdentity.PublicIdentityJSON, newIdentity.Fingerprint, newIdentity.Suite, newIdentity.CreatedAt, input.AuthSub); err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE message_crypto_backups SET identity_fingerprint = ?, suite = ?, kdf = ?, kdf_iterations = ?,
		 salt = ?, nonce = ?, ciphertext = ?, version = ?, updated_at = ? WHERE auth_sub = ?`,
		newBackup.IdentityFingerprint, newBackup.Suite, newBackup.KDF, newBackup.KDFIterations,
		newBackup.Salt, newBackup.Nonce, newBackup.Ciphertext, newBackup.Version, newBackup.UpdatedAt, input.AuthSub); err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	deleted, err := tx.ExecContext(ctx, "DELETE FROM message_crypto_group_wraps WHERE recipient_auth_sub = ?", input.AuthSub)
	if err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	deletedWraps, _ := deleted.RowsAffected()
	if _, err := tx.ExecContext(ctx, "DELETE FROM message_prepared_sends WHERE auth_sub = ?", input.AuthSub); err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return ResetCryptoIdentityResult{}, err
	}
	return ResetCryptoIdentityResult{
		Status: "reset", Identity: newIdentity, Backup: newBackup, DeletedWraps: deletedWraps,
	}, nil
}
