package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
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

const cryptoWrapColumns = `group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
	nonce, wrapped_key, created_by_auth_sub, EXTRACT(EPOCH FROM created_at)::bigint`

func scanCryptoWrap(row interface{ Scan(...any) error }) (CryptoGroupWrap, error) {
	var v CryptoGroupWrap
	err := row.Scan(&v.GroupID, &v.RecipientAuthSub, &v.Suite, &v.RecipientFingerprint,
		&v.EphemeralPublicKey, &v.Nonce, &v.WrappedKey, &v.CreatedByAuthSub, &v.CreatedAt)
	return v, err
}

func (s *Store) CryptoGroupWrap(ctx context.Context, groupID, authSub string) (*CryptoGroupWrap, error) {
	v, err := scanCryptoWrap(s.db.QueryRowContext(ctx,
		`SELECT `+cryptoWrapColumns+`
		 FROM message_crypto_group_wraps WHERE group_id = $1 AND recipient_auth_sub = $2`, groupID, authSub))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &v, nil
}

func (s *Store) CryptoGroupWraps(ctx context.Context, groupID string) ([]CryptoGroupWrap, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+cryptoWrapColumns+`
		 FROM message_crypto_group_wraps WHERE group_id = $1 ORDER BY recipient_auth_sub`, groupID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CryptoGroupWrap
	for rows.Next() {
		v, err := scanCryptoWrap(rows)
		if err != nil {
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
		`INSERT INTO message_crypto_group_wraps
		 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
		  nonce, wrapped_key, created_by_auth_sub, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9))
		 ON CONFLICT (group_id, recipient_auth_sub) DO NOTHING`,
		v.GroupID, v.RecipientAuthSub, v.Suite, v.RecipientFingerprint, v.EphemeralPublicKey,
		v.Nonce, v.WrappedKey, v.CreatedByAuthSub, v.CreatedAt)
	if err != nil {
		return false, err
	}
	n, _ := result.RowsAffected()
	return n > 0, nil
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
	ordered := append([]messages.WrapFields(nil), wraps...)
	sort.Slice(ordered, func(i, j int) bool { return ordered[i].RecipientAuthSub < ordered[j].RecipientAuthSub })
	var result InitialWrapsResult
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		inserted, unchanged := 0, 0
		for _, wrap := range ordered {
			var fingerprint string
			err := tx.QueryRowContext(ctx,
				`SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`,
				wrap.RecipientAuthSub).Scan(&fingerprint)
			if errors.Is(err, sql.ErrNoRows) {
				return cryptoErr("not_found", "recipient has no registered identity")
			}
			if err != nil {
				return err
			}
			if fingerprint != wrap.RecipientFingerprint {
				return cryptoErr("stale_state", "recipient identity fingerprint changed")
			}
			existing, err := scanCryptoWrap(tx.QueryRowContext(ctx,
				`SELECT `+cryptoWrapColumns+`
				 FROM message_crypto_group_wraps
				 WHERE group_id = $1 AND recipient_auth_sub = $2 FOR UPDATE`, groupID, wrap.RecipientAuthSub))
			if err == nil {
				if !sameWrap(existing, wrap) {
					return cryptoErr("write_once", "existing wrap cannot be overwritten")
				}
				unchanged++
				continue
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO message_crypto_group_wraps
				 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
				  nonce, wrapped_key, created_by_auth_sub, created_at)
				 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9))`,
				groupID, wrap.RecipientAuthSub, wrap.Suite, wrap.RecipientFingerprint,
				wrap.EphemeralPublicKey, wrap.Nonce, wrap.WrappedKey, wrap.CreatedByAuthSub, nowTime); err != nil {
				return err
			}
			inserted++
		}
		result = InitialWrapsResult{Inserted: inserted, Unchanged: unchanged}
		return nil
	})
	if err != nil {
		return InitialWrapsResult{}, err
	}
	return result, nil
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
	var result RepairWrapResult
	err = s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		var fingerprint string
		var identityCreatedAt int64
		err := tx.QueryRowContext(ctx,
			`SELECT fingerprint, EXTRACT(EPOCH FROM created_at)::bigint
			 FROM message_crypto_identities WHERE auth_sub = $1 FOR UPDATE`, recipient).
			Scan(&fingerprint, &identityCreatedAt)
		if errors.Is(err, sql.ErrNoRows) {
			return cryptoErr("not_found", "recipient has no registered identity")
		}
		if err != nil {
			return err
		}
		if fingerprint != wrap.RecipientFingerprint {
			return cryptoErr("stale_state", "recipient identity fingerprint changed")
		}
		if identityCreatedAt > groupCreatedAt {
			return cryptoErr("stale_state", "cannot repair a wrap into a group predating the recipient's current identity")
		}
		existing, err := scanCryptoWrap(tx.QueryRowContext(ctx,
			`SELECT `+cryptoWrapColumns+`
			 FROM message_crypto_group_wraps
			 WHERE group_id = $1 AND recipient_auth_sub = $2 FOR UPDATE`, groupID, recipient))
		if err == nil {
			if !sameWrap(existing, wrap) {
				return cryptoErr("write_once", "existing wrap cannot be overwritten")
			}
			result = RepairWrapResult{Status: "unchanged", Wrap: existing}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO message_crypto_group_wraps
			 (group_id, recipient_auth_sub, suite, recipient_fingerprint, ephemeral_public_key,
			  nonce, wrapped_key, created_by_auth_sub, created_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, to_timestamp($9))`,
			wrap.GroupID, wrap.RecipientAuthSub, wrap.Suite, wrap.RecipientFingerprint,
			wrap.EphemeralPublicKey, wrap.Nonce, wrap.WrappedKey, wrap.CreatedByAuthSub, nowTime); err != nil {
			return err
		}
		result = RepairWrapResult{Status: "created", Wrap: wrapFromFields(wrap, nowTime)}
		return nil
	})
	if err != nil {
		return RepairWrapResult{}, err
	}
	return result, nil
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
	rows, err := s.db.QueryContext(ctx,
		"SELECT recipient_auth_sub FROM message_crypto_group_wraps WHERE group_id = $1 ORDER BY recipient_auth_sub", groupID)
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
	var deleted int64
	err := s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx,
			"DELETE FROM message_crypto_group_wraps WHERE group_id = $1", groupID)
		if err != nil {
			return fmt.Errorf("delete crypto group wraps: %w", err)
		}
		deleted, err = result.RowsAffected()
		if err != nil {
			return fmt.Errorf("count deleted crypto group wraps: %w", err)
		}
		return nil
	})
	if err != nil {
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
			`SELECT recipient_fingerprint FROM message_crypto_group_wraps
			 WHERE group_id = $1 AND recipient_auth_sub = $2`, groupID, sub).Scan(&wrapFP)
		if errors.Is(wrapErr, sql.ErrNoRows) {
			cov.MissingCount++
			continue
		}
		if wrapErr != nil {
			return WrapCoverage{}, wrapErr
		}
		var identityFP string
		identityErr := s.db.QueryRowContext(ctx,
			`SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = $1`, sub).Scan(&identityFP)
		if identityErr != nil && !errors.Is(identityErr, sql.ErrNoRows) {
			return WrapCoverage{}, identityErr
		}
		if errors.Is(identityErr, sql.ErrNoRows) || identityFP != wrapFP {
			cov.StaleCount++
			continue
		}
		cov.Present++
	}
	cov.Complete = len(roster) > 0 && cov.MissingCount == 0 && cov.StaleCount == 0
	return cov, nil
}
