package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

var ErrConflict = errors.New("conflict")
var ErrNotFound = errors.New("not found")
var ErrIdentityMissing = errors.New("identity_missing")
var ErrFingerprintMismatch = errors.New("fingerprint_mismatch")
var ErrStaleState = errors.New("stale_state")
var ErrWriteOnce = errors.New("write_once")
var ErrForbidden = errors.New("forbidden")
var ErrExpired = errors.New("expired")
var ErrInvalidInput = errors.New("invalid_input")

// CryptoStoreError carries the TS-equivalent typed code and message.
type CryptoStoreError struct {
	Code    string
	Message string
}

func (e *CryptoStoreError) Error() string { return e.Message }

func cryptoErr(code, message string) *CryptoStoreError {
	return &CryptoStoreError{Code: code, Message: message}
}

func CryptoErrorCode(err error) string {
	var ce *CryptoStoreError
	if errors.As(err, &ce) {
		return ce.Code
	}
	switch {
	case errors.Is(err, ErrConflict):
		return "conflict"
	case errors.Is(err, ErrNotFound):
		return "not_found"
	case errors.Is(err, ErrIdentityMissing):
		return "identity_missing"
	case errors.Is(err, ErrFingerprintMismatch):
		return "fingerprint_mismatch"
	case errors.Is(err, ErrStaleState):
		return "stale_state"
	case errors.Is(err, ErrWriteOnce):
		return "write_once"
	case errors.Is(err, ErrForbidden):
		return "forbidden"
	case errors.Is(err, ErrExpired):
		return "expired"
	case errors.Is(err, ErrInvalidInput):
		return "invalid_input"
	default:
		return ""
	}
}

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

type CryptoGroupWrap struct {
	GroupID              string
	RecipientAuthSub     string
	Suite                string
	RecipientFingerprint string
	EphemeralPublicKey   string
	Nonce                string
	WrappedKey           string
	CreatedByAuthSub     string
	CreatedAt            int64
}

type PreparedSend struct {
	AuthSub           string
	Route             string
	IdempotencyKey    string
	RequestHash       string
	ContentProtection string
	ContentEnvelope   string
	NotificationPath  *string
	CreatedAt         int64
	ExpiresAt         int64
}

const (
	PreparedSendTTLSeconds              = 31 * 24 * 60 * 60
	PreparedSendExpiredRetentionSeconds = 60 * 24 * 60 * 60
)

func nowOr(now int64) (int64, error) {
	if now == 0 {
		return time.Now().Unix(), nil
	}
	if now <= 0 {
		return 0, cryptoErr("invalid_input", "invalid timestamp")
	}
	return now, nil
}

func assertVisibleRef(value, field string) error {
	if !messages.IsVisibleRef(value) {
		return cryptoErr("invalid_input", "invalid "+field)
	}
	return nil
}

// NormalizedPublicIdentity mirrors normalizePublicIdentityInput.
type NormalizedPublicIdentity struct {
	Document           messages.PublicIdentityDocument
	PublicIdentityJSON string
	Fingerprint        string
	Suite              string
}

func NormalizePublicIdentity(publicIdentityJSON, fingerprint string, fingerprintPresent bool) (NormalizedPublicIdentity, error) {
	parsed, err := messages.ParseJSONValue([]byte(publicIdentityJSON))
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "public identity is not valid JSON")
	}
	doc, err := messages.ValidatePublicIdentityDocument(parsed)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	canonical, err := messages.WritePublicIdentityJSON(doc)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	if canonical != publicIdentityJSON {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "public identity is not canonical JSON")
	}
	derived, err := messages.ComputeIdentityFingerprint(doc)
	if err != nil {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", err.Error())
	}
	if fingerprintPresent && fingerprint != derived {
		return NormalizedPublicIdentity{}, cryptoErr("invalid_input", "identity fingerprint mismatch")
	}
	return NormalizedPublicIdentity{
		Document: doc, PublicIdentityJSON: canonical, Fingerprint: derived, Suite: messages.E2EESuite,
	}, nil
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

type ResetCryptoIdentityInput struct {
	AuthSub               string
	ExpectedFingerprint   string
	ExpectedBackupVersion int
	PublicIdentityJSON    string
	Fingerprint           string
	FingerprintPresent    bool
	KDF                   string
	KDFIterations         int
	Salt                  string
	Nonce                 string
	Ciphertext            string
	Now                   int64
}

type ResetCryptoIdentityResult struct {
	Status               string
	Identity             CryptoIdentity
	Backup               CryptoBackup
	DeletedWraps         int64
	CurrentFingerprint   *string
	CurrentBackupVersion *int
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

func firstErr(a, b error) error {
	if a != nil && a != sql.ErrNoRows {
		return a
	}
	return b
}

func (s *Store) CryptoGroupWrap(ctx context.Context, groupID, authSub string) (*CryptoGroupWrap, error) {
	var v CryptoGroupWrap
	err := s.db.QueryRowContext(ctx,
		`SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		        nonce, wrapped_key, created_by_auth_sub, created_at
		 FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`, groupID, authSub).
		Scan(&v.GroupID, &v.RecipientAuthSub, &v.Suite, &v.RecipientFingerprint,
			&v.EphemeralPublicKey, &v.Nonce, &v.WrappedKey, &v.CreatedByAuthSub, &v.CreatedAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

func (s *Store) CryptoGroupWraps(ctx context.Context, groupID string) ([]CryptoGroupWrap, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		        nonce, wrapped_key, created_by_auth_sub, created_at
		 FROM message_crypto_group_wraps WHERE group_id = ? ORDER BY recipient_auth_sub`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CryptoGroupWrap
	for rows.Next() {
		var v CryptoGroupWrap
		if err := rows.Scan(&v.GroupID, &v.RecipientAuthSub, &v.Suite, &v.RecipientFingerprint,
			&v.EphemeralPublicKey, &v.Nonce, &v.WrappedKey, &v.CreatedByAuthSub, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

func (s *Store) InsertCryptoGroupWrap(ctx context.Context, v CryptoGroupWrap) (bool, error) {
	if v.CreatedAt == 0 {
		v.CreatedAt = time.Now().Unix()
	}
	result, err := s.db.ExecContext(ctx,
		`INSERT OR IGNORE INTO message_crypto_group_wraps
		 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		  nonce, wrapped_key, created_by_auth_sub, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		v.GroupID, v.RecipientAuthSub, v.Suite, v.RecipientFingerprint, v.EphemeralPublicKey,
		v.Nonce, v.WrappedKey, v.CreatedByAuthSub, v.CreatedAt)
	if err != nil {
		return false, err
	}
	n, _ := result.RowsAffected()
	return n > 0, nil
}

func wrapFields(w CryptoGroupWrap) messages.WrapFields {
	return messages.WrapFields{
		GroupID: w.GroupID, RecipientAuthSub: w.RecipientAuthSub, Suite: w.Suite,
		RecipientFingerprint: w.RecipientFingerprint, EphemeralPublicKey: w.EphemeralPublicKey,
		Nonce: w.Nonce, WrappedKey: w.WrappedKey, CreatedByAuthSub: w.CreatedByAuthSub,
	}
}

func wrapFromFields(f messages.WrapFields, createdAt int64) CryptoGroupWrap {
	return CryptoGroupWrap{
		GroupID: f.GroupID, RecipientAuthSub: f.RecipientAuthSub, Suite: f.Suite,
		RecipientFingerprint: f.RecipientFingerprint, EphemeralPublicKey: f.EphemeralPublicKey,
		Nonce: f.Nonce, WrappedKey: f.WrappedKey, CreatedByAuthSub: f.CreatedByAuthSub, CreatedAt: createdAt,
	}
}

func sameWrap(row CryptoGroupWrap, f messages.WrapFields) bool {
	return row.GroupID == f.GroupID && row.RecipientAuthSub == f.RecipientAuthSub &&
		row.Suite == f.Suite && row.RecipientFingerprint == f.RecipientFingerprint &&
		row.EphemeralPublicKey == f.EphemeralPublicKey && row.Nonce == f.Nonce &&
		row.WrappedKey == f.WrappedKey && row.CreatedByAuthSub == f.CreatedByAuthSub
}

type InitialWrapsResult struct {
	Inserted  int
	Unchanged int
}

func (s *Store) WriteInitialCryptoGroupWraps(ctx context.Context, groupID, caller, creator string, roster []string, wraps []messages.WrapFields, now int64) (InitialWrapsResult, error) {
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return InitialWrapsResult{}, err
	}
	if err := assertVisibleRef(caller, "auth subject"); err != nil {
		return InitialWrapsResult{}, err
	}
	if err := assertVisibleRef(creator, "group creator"); err != nil {
		return InitialWrapsResult{}, err
	}
	if caller != creator {
		return InitialWrapsResult{}, cryptoErr("forbidden", "only the group creator may write initial wraps")
	}
	if len(roster) == 0 {
		return InitialWrapsResult{}, cryptoErr("invalid_input", "active roster is required")
	}
	rosterSet := map[string]bool{}
	for _, sub := range roster {
		if err := assertVisibleRef(sub, "roster member"); err != nil {
			return InitialWrapsResult{}, err
		}
		if rosterSet[sub] {
			return InitialWrapsResult{}, cryptoErr("invalid_input", "duplicate roster member")
		}
		rosterSet[sub] = true
	}
	if len(wraps) != len(roster) {
		return InitialWrapsResult{}, cryptoErr("invalid_input", "wrap recipient set must match the active roster")
	}
	seen := map[string]bool{}
	for _, wrap := range wraps {
		if wrap.GroupID != groupID {
			return InitialWrapsResult{}, cryptoErr("invalid_input", "wrap group id mismatch")
		}
		if wrap.CreatedByAuthSub != caller {
			return InitialWrapsResult{}, cryptoErr("forbidden", "wrap creator mismatch")
		}
		if !rosterSet[wrap.RecipientAuthSub] || seen[wrap.RecipientAuthSub] {
			return InitialWrapsResult{}, cryptoErr("invalid_input", "wrap recipient set must match the active roster")
		}
		seen[wrap.RecipientAuthSub] = true
	}
	nowTime, err := nowOr(now)
	if err != nil {
		return InitialWrapsResult{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return InitialWrapsResult{}, err
	}
	defer tx.Rollback()
	inserted, unchanged := 0, 0
	for _, wrap := range wraps {
		var fingerprint string
		err := tx.QueryRowContext(ctx, `SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`, wrap.RecipientAuthSub).Scan(&fingerprint)
		if err == sql.ErrNoRows {
			return InitialWrapsResult{}, cryptoErr("not_found", "recipient has no registered identity")
		}
		if err != nil {
			return InitialWrapsResult{}, err
		}
		if fingerprint != wrap.RecipientFingerprint {
			return InitialWrapsResult{}, cryptoErr("stale_state", "recipient identity fingerprint changed")
		}
		var existing CryptoGroupWrap
		err = tx.QueryRowContext(ctx,
			`SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
			        nonce, wrapped_key, created_by_auth_sub, created_at
			 FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`, groupID, wrap.RecipientAuthSub).
			Scan(&existing.GroupID, &existing.RecipientAuthSub, &existing.Suite, &existing.RecipientFingerprint,
				&existing.EphemeralPublicKey, &existing.Nonce, &existing.WrappedKey, &existing.CreatedByAuthSub, &existing.CreatedAt)
		if err == nil {
			if !sameWrap(existing, wrap) {
				return InitialWrapsResult{}, cryptoErr("write_once", "existing wrap cannot be overwritten")
			}
			unchanged++
			continue
		}
		if err != sql.ErrNoRows {
			return InitialWrapsResult{}, err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO message_crypto_group_wraps
			 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
			  nonce, wrapped_key, created_by_auth_sub, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			groupID, wrap.RecipientAuthSub, wrap.Suite, wrap.RecipientFingerprint,
			wrap.EphemeralPublicKey, wrap.Nonce, wrap.WrappedKey, wrap.CreatedByAuthSub, nowTime); err != nil {
			return InitialWrapsResult{}, err
		}
		inserted++
	}
	if err := tx.Commit(); err != nil {
		return InitialWrapsResult{}, err
	}
	return InitialWrapsResult{Inserted: inserted, Unchanged: unchanged}, nil
}

type RepairWrapResult struct {
	Status string
	Wrap   CryptoGroupWrap
}

func (s *Store) CreateCryptoGroupWrapRepair(ctx context.Context, groupID, caller, recipient string, wrap messages.WrapFields, activeRoster []string, callerIsActiveMember bool, groupCreatedAt int64, now int64) (RepairWrapResult, error) {
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return RepairWrapResult{}, err
	}
	if err := assertVisibleRef(caller, "auth subject"); err != nil {
		return RepairWrapResult{}, err
	}
	if err := assertVisibleRef(recipient, "auth subject"); err != nil {
		return RepairWrapResult{}, err
	}
	if !callerIsActiveMember {
		return RepairWrapResult{}, cryptoErr("forbidden", "active membership is required for wrap repair")
	}
	if groupCreatedAt <= 0 {
		return RepairWrapResult{}, cryptoErr("invalid_input", "invalid group creation time")
	}
	if wrap.GroupID != groupID || wrap.RecipientAuthSub != recipient || wrap.CreatedByAuthSub != caller {
		return RepairWrapResult{}, cryptoErr("invalid_input", "wrap repair binding mismatch")
	}
	inRoster := false
	for _, sub := range activeRoster {
		if sub == recipient {
			inRoster = true
			break
		}
	}
	if !inRoster {
		return RepairWrapResult{}, cryptoErr("invalid_input", "recipient is not on the active roster")
	}
	nowTime, err := nowOr(now)
	if err != nil {
		return RepairWrapResult{}, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return RepairWrapResult{}, err
	}
	defer tx.Rollback()
	var fingerprint string
	var identityCreatedAt int64
	err = tx.QueryRowContext(ctx, `SELECT fingerprint, created_at FROM message_crypto_identities WHERE auth_sub = ?`, recipient).Scan(&fingerprint, &identityCreatedAt)
	if err == sql.ErrNoRows {
		return RepairWrapResult{}, cryptoErr("not_found", "recipient has no registered identity")
	}
	if err != nil {
		return RepairWrapResult{}, err
	}
	if fingerprint != wrap.RecipientFingerprint {
		return RepairWrapResult{}, cryptoErr("stale_state", "recipient identity fingerprint changed")
	}
	if identityCreatedAt > groupCreatedAt {
		return RepairWrapResult{}, cryptoErr("stale_state", "cannot repair a wrap into a group predating the recipient's current identity")
	}
	var existing CryptoGroupWrap
	err = tx.QueryRowContext(ctx,
		`SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		        nonce, wrapped_key, created_by_auth_sub, created_at
		 FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`, groupID, recipient).
		Scan(&existing.GroupID, &existing.RecipientAuthSub, &existing.Suite, &existing.RecipientFingerprint,
			&existing.EphemeralPublicKey, &existing.Nonce, &existing.WrappedKey, &existing.CreatedByAuthSub, &existing.CreatedAt)
	if err == nil {
		if !sameWrap(existing, wrap) {
			return RepairWrapResult{}, cryptoErr("write_once", "existing wrap cannot be overwritten")
		}
		return RepairWrapResult{Status: "unchanged", Wrap: existing}, nil
	}
	if err != sql.ErrNoRows {
		return RepairWrapResult{}, err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_crypto_group_wraps
		 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		  nonce, wrapped_key, created_by_auth_sub, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		wrap.GroupID, wrap.RecipientAuthSub, wrap.Suite, wrap.RecipientFingerprint,
		wrap.EphemeralPublicKey, wrap.Nonce, wrap.WrappedKey, wrap.CreatedByAuthSub, nowTime); err != nil {
		return RepairWrapResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return RepairWrapResult{}, err
	}
	return RepairWrapResult{Status: "created", Wrap: wrapFromFields(wrap, nowTime)}, nil
}

func (s *Store) GetOwnCryptoGroupWrap(ctx context.Context, authSub, groupID string, activeMember bool) (*CryptoGroupWrap, error) {
	if err := assertVisibleRef(authSub, "auth subject"); err != nil {
		return nil, err
	}
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return nil, err
	}
	if !activeMember {
		return nil, cryptoErr("forbidden", "active membership is required")
	}
	return s.CryptoGroupWrap(ctx, groupID, authSub)
}

func (s *Store) CryptoGroupWrapRecipientSubjects(ctx context.Context, groupID string) ([]string, error) {
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, "SELECT recipient_auth_sub FROM message_crypto_group_wraps WHERE group_id = ? ORDER BY recipient_auth_sub", groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var sub string
		if err := rows.Scan(&sub); err != nil {
			return nil, err
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}

type WrapCoverage struct {
	Complete     bool `json:"complete"`
	Present      int  `json:"present"`
	Required     int  `json:"required"`
	MissingCount int  `json:"missingCount"`
	StaleCount   int  `json:"staleCount"`
}

func (s *Store) CryptoGroupWrapCoverage(ctx context.Context, groupID string, activeRoster []string) (WrapCoverage, error) {
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return WrapCoverage{}, err
	}
	seen := map[string]bool{}
	roster := []string{}
	for _, sub := range activeRoster {
		if err := assertVisibleRef(sub, "roster member"); err != nil {
			return WrapCoverage{}, err
		}
		if !seen[sub] {
			seen[sub] = true
			roster = append(roster, sub)
		}
	}
	var cov WrapCoverage
	cov.Required = len(roster)
	for _, sub := range roster {
		var wrapFP string
		wrapErr := s.db.QueryRowContext(ctx,
			`SELECT recipient_fingerprint FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`, groupID, sub).Scan(&wrapFP)
		if wrapErr == sql.ErrNoRows {
			cov.MissingCount++
			continue
		}
		if wrapErr != nil {
			return WrapCoverage{}, wrapErr
		}
		var identityFP string
		identityErr := s.db.QueryRowContext(ctx, `SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`, sub).Scan(&identityFP)
		if identityErr == sql.ErrNoRows || identityFP != wrapFP {
			cov.StaleCount++
			continue
		}
		if identityErr != nil {
			return WrapCoverage{}, identityErr
		}
		cov.Present++
	}
	cov.Complete = len(roster) > 0 && cov.MissingCount == 0 && cov.StaleCount == 0
	return cov, nil
}

func (s *Store) PreparedSend(ctx context.Context, authSub, route, idempotencyKey string) (*PreparedSend, error) {
	var v PreparedSend
	var path sql.NullString
	err := s.db.QueryRowContext(ctx,
		`SELECT auth_sub, route, idempotency_key, request_hash, content_protection,
		        content_envelope, notification_path, created_at, expires_at
		 FROM message_prepared_sends WHERE auth_sub = ? AND route = ? AND idempotency_key = ?`,
		authSub, route, idempotencyKey).
		Scan(&v.AuthSub, &v.Route, &v.IdempotencyKey, &v.RequestHash, &v.ContentProtection,
			&v.ContentEnvelope, &path, &v.CreatedAt, &v.ExpiresAt)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if path.Valid {
		v.NotificationPath = &path.String
	}
	return &v, nil
}

func (s *Store) InsertPreparedSend(ctx context.Context, v PreparedSend) error {
	var notification any
	if v.NotificationPath != nil {
		notification = *v.NotificationPath
	}
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO message_prepared_sends
		 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
		  notification_path, created_at, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		v.AuthSub, v.Route, v.IdempotencyKey, v.RequestHash, v.ContentProtection, v.ContentEnvelope,
		notification, v.CreatedAt, v.ExpiresAt)
	return err
}

type ReservePreparedSendInput struct {
	AuthSub           string
	Route             string
	IdempotencyKey    string
	RequestHash       string
	ContentProtection string
	ContentEnvelope   string
	NotificationPath  *string
	Now               int64
	TTLSeconds        int
}

type ReservePreparedSendResult struct {
	Status   string
	Prepared PreparedSend
}

// ReservePreparedSend atomically reserves/reuses/conflicts/expires a prepared
// send row.
func (s *Store) ReservePreparedSend(ctx context.Context, input ReservePreparedSendInput) (ReservePreparedSendResult, error) {
	if err := assertVisibleRef(input.AuthSub, "auth subject"); err != nil {
		return ReservePreparedSendResult{}, err
	}
	if !messages.IsVisibleRef(input.Route) {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid prepared-send route")
	}
	if !messages.IsVisibleRef(input.IdempotencyKey) {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid idempotency key")
	}
	if !messages.FingerprintPattern.MatchString(input.RequestHash) {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid request hash")
	}
	if !messages.IsContentProtection(input.ContentProtection) {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid content protection")
	}
	if len(input.ContentEnvelope) < 1 || len(input.ContentEnvelope) > messages.EnvelopeEncodedMaxChars || !messages.RegexEnvelopeChars(input.ContentEnvelope) {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid content envelope")
	}
	var notificationPath *string
	if input.NotificationPath != nil {
		validated, err := messages.ValidateNotificationPath(*input.NotificationPath)
		if err != nil {
			return ReservePreparedSendResult{}, cryptoErr("invalid_input", err.Error())
		}
		notificationPath = &validated
	}
	now, err := nowOr(input.Now)
	if err != nil {
		return ReservePreparedSendResult{}, err
	}
	ttl := input.TTLSeconds
	if ttl == 0 {
		ttl = PreparedSendTTLSeconds
	}
	if ttl < 1 {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid prepared-send ttl")
	}
	expiresAt := now + int64(ttl)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return ReservePreparedSendResult{}, err
	}
	defer tx.Rollback()
	var existing PreparedSend
	var path sql.NullString
	err = tx.QueryRowContext(ctx,
		`SELECT auth_sub, route, idempotency_key, request_hash, content_protection,
		        content_envelope, notification_path, created_at, expires_at
		 FROM message_prepared_sends WHERE auth_sub = ? AND route = ? AND idempotency_key = ?`,
		input.AuthSub, input.Route, input.IdempotencyKey).
		Scan(&existing.AuthSub, &existing.Route, &existing.IdempotencyKey, &existing.RequestHash,
			&existing.ContentProtection, &existing.ContentEnvelope, &path, &existing.CreatedAt, &existing.ExpiresAt)
	if err == nil {
		if path.Valid {
			existing.NotificationPath = &path.String
		}
		if existing.ExpiresAt <= now {
			return ReservePreparedSendResult{Status: "expired", Prepared: existing}, nil
		}
		samePath := (existing.NotificationPath == nil && notificationPath == nil) ||
			(existing.NotificationPath != nil && notificationPath != nil && *existing.NotificationPath == *notificationPath)
		if existing.RequestHash != input.RequestHash || existing.ContentProtection != input.ContentProtection ||
			existing.ContentEnvelope != input.ContentEnvelope || !samePath {
			return ReservePreparedSendResult{Status: "conflict", Prepared: existing}, nil
		}
		return ReservePreparedSendResult{Status: "reused", Prepared: existing}, nil
	}
	if err != sql.ErrNoRows {
		return ReservePreparedSendResult{}, err
	}
	var notification any
	if notificationPath != nil {
		notification = *notificationPath
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO message_prepared_sends
		 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
		  notification_path, created_at, expires_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		input.AuthSub, input.Route, input.IdempotencyKey, input.RequestHash, input.ContentProtection,
		input.ContentEnvelope, notification, now, expiresAt); err != nil {
		return ReservePreparedSendResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return ReservePreparedSendResult{}, err
	}
	return ReservePreparedSendResult{
		Status: "reserved",
		Prepared: PreparedSend{
			AuthSub: input.AuthSub, Route: input.Route, IdempotencyKey: input.IdempotencyKey,
			RequestHash: input.RequestHash, ContentProtection: input.ContentProtection,
			ContentEnvelope: input.ContentEnvelope, NotificationPath: notificationPath,
			CreatedAt: now, ExpiresAt: expiresAt,
		},
	}, nil
}

// PurgeExpiredPreparedSends keeps rows inside the 60-day grace window so stale
// replays surface an expired conflict.
func (s *Store) PurgeExpiredPreparedSends(ctx context.Context, now int64) (int64, error) {
	if now <= 0 {
		now = time.Now().Unix()
	}
	result, err := s.db.ExecContext(ctx, "DELETE FROM message_prepared_sends WHERE expires_at <= ?", now-PreparedSendExpiredRetentionSeconds)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

func (s *Store) SetUserIDKCols() {}

func MustJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}
