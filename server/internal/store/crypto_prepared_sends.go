package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/messages"
)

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

const preparedSendSelectColumns = `auth_sub, route, idempotency_key, request_hash,
	content_protection, content_envelope, notification_path,
	EXTRACT(EPOCH FROM created_at)::bigint, EXTRACT(EPOCH FROM expires_at)::bigint`

func scanPreparedSend(scanner interface{ Scan(...any) error }, extra ...any) (PreparedSend, error) {
	var v PreparedSend
	var path sql.NullString
	dest := []any{&v.AuthSub, &v.Route, &v.IdempotencyKey, &v.RequestHash,
		&v.ContentProtection, &v.ContentEnvelope, &path, &v.CreatedAt, &v.ExpiresAt}
	dest = append(dest, extra...)
	err := scanner.Scan(dest...)
	if path.Valid {
		v.NotificationPath = &path.String
	}
	return v, err
}

func (s *Store) PreparedSend(ctx context.Context, authSub, route, idempotencyKey string) (*PreparedSend, error) {
	v, err := scanPreparedSend(s.db.QueryRowContext(ctx,
		`SELECT `+preparedSendSelectColumns+`
		 FROM message_prepared_sends WHERE auth_sub = $1 AND route = $2 AND idempotency_key = $3`,
		authSub, route, idempotencyKey))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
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
		 VALUES ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8), to_timestamp($9))`,
		v.AuthSub, v.Route, v.IdempotencyKey, v.RequestHash, v.ContentProtection, v.ContentEnvelope,
		notification, v.CreatedAt, v.ExpiresAt)
	return err
}

// ReservePreparedSend atomically reserves/reuses/conflicts/expires a prepared
// send row using INSERT ... ON CONFLICT DO NOTHING + re-read/row lock. A
// conflict row that disappears before the re-read is retried at most 3 times
// and always returns a defined reserved/reused/conflict/expired result.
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
	ttl := input.TTLSeconds
	if ttl == 0 {
		ttl = PreparedSendTTLSeconds
	}
	if ttl < 1 {
		return ReservePreparedSendResult{}, cryptoErr("invalid_input", "invalid prepared-send ttl")
	}
	var notification any
	if notificationPath != nil {
		notification = *notificationPath
	}
	for attempt := 0; attempt < 3; attempt++ {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return ReservePreparedSendResult{}, err
		}
		if err := setTxTimeouts(ctx, tx, 15*time.Second); err != nil {
			_ = tx.Rollback()
			return ReservePreparedSendResult{}, err
		}
		var createdAt, expiresAt int64
		err = tx.QueryRowContext(ctx,
			`INSERT INTO message_prepared_sends
			 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
			  notification_path, created_at, expires_at)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, now(), now() + make_interval(secs => $8))
			 ON CONFLICT (auth_sub, route, idempotency_key) DO NOTHING
			 RETURNING EXTRACT(EPOCH FROM created_at)::bigint, EXTRACT(EPOCH FROM expires_at)::bigint`,
			input.AuthSub, input.Route, input.IdempotencyKey, input.RequestHash, input.ContentProtection,
			input.ContentEnvelope, notification, ttl).Scan(&createdAt, &expiresAt)
		if err == nil {
			if err := tx.Commit(); err != nil {
				return ReservePreparedSendResult{}, err
			}
			return ReservePreparedSendResult{
				Status: "reserved",
				Prepared: PreparedSend{
					AuthSub: input.AuthSub, Route: input.Route, IdempotencyKey: input.IdempotencyKey,
					RequestHash: input.RequestHash, ContentProtection: input.ContentProtection,
					ContentEnvelope: input.ContentEnvelope, NotificationPath: notificationPath,
					CreatedAt: createdAt, ExpiresAt: expiresAt,
				},
			}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			_ = tx.Rollback()
			return ReservePreparedSendResult{}, err
		}
		var expired bool
		existing, readErr := scanPreparedSend(tx.QueryRowContext(ctx,
			`SELECT `+preparedSendSelectColumns+`, (expires_at <= now())
			 FROM message_prepared_sends
			 WHERE auth_sub = $1 AND route = $2 AND idempotency_key = $3
			 FOR UPDATE`,
			input.AuthSub, input.Route, input.IdempotencyKey), &expired)
		if errors.Is(readErr, sql.ErrNoRows) {
			_ = tx.Rollback()
			continue
		}
		if readErr != nil {
			_ = tx.Rollback()
			return ReservePreparedSendResult{}, readErr
		}
		_ = tx.Commit()
		if expired {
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
	return ReservePreparedSendResult{Status: "conflict"}, nil
}

// PurgeExpiredPreparedSends deletes prepared-send rows whose grace window has
// elapsed using PostgreSQL server time.
func (s *Store) PurgeExpiredPreparedSends(ctx context.Context) (int64, error) {
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM message_prepared_sends
		 WHERE expires_at <= now() - make_interval(secs => $1)`,
		PreparedSendExpiredRetentionSeconds)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// PurgeExpiredPreparedSendsBatch deletes at most one bounded batch of prepared
// sends whose grace window has elapsed using PostgreSQL server time.
func (s *Store) PurgeExpiredPreparedSendsBatch(ctx context.Context, limit int) (int64, error) {
	if limit <= 0 {
		return 0, cryptoErr("invalid_input", "invalid prepared-send purge limit")
	}
	if limit > preparedSendPurgeMaxBatchSize {
		limit = preparedSendPurgeMaxBatchSize
	}
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM message_prepared_sends
		 WHERE (auth_sub, route, idempotency_key) IN (
		   SELECT auth_sub, route, idempotency_key FROM message_prepared_sends
		   WHERE expires_at <= now() - make_interval(secs => $1)
		   ORDER BY expires_at, auth_sub, route, idempotency_key
		   LIMIT $2
		 )`, PreparedSendExpiredRetentionSeconds, limit)
	if err != nil {
		return 0, fmt.Errorf("purge expired prepared sends batch: %w", err)
	}
	return result.RowsAffected()
}
