package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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

// DeleteCryptoGroupWraps removes every recipient wrap for a group in one
// transaction and returns the deleted row count. Missing rows are a no-op.
func (s *Store) DeleteCryptoGroupWraps(ctx context.Context, groupID string) (int64, error) {
	if err := assertVisibleRef(groupID, "group id"); err != nil {
		return 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, "DELETE FROM message_crypto_group_wraps WHERE group_id = ?", groupID)
	if err != nil {
		return 0, fmt.Errorf("delete crypto group wraps: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("count deleted crypto group wraps: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return deleted, nil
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
