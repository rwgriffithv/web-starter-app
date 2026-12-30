package store

import (
	"context"
	"database/sql"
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

// PurgeExpiredPreparedSendsBatch deletes at most one bounded batch of prepared
// sends whose grace window has elapsed using the exact retention predicate.
func (s *Store) PurgeExpiredPreparedSendsBatch(ctx context.Context, now int64, limit int) (int64, error) {
	if limit <= 0 {
		return 0, cryptoErr("invalid_input", "invalid prepared-send purge limit")
	}
	if limit > preparedSendPurgeMaxBatchSize {
		limit = preparedSendPurgeMaxBatchSize
	}
	if now <= 0 {
		now = time.Now().Unix()
	}
	result, err := s.db.ExecContext(ctx,
		`DELETE FROM message_prepared_sends
		 WHERE rowid IN (
			SELECT rowid FROM message_prepared_sends
			WHERE expires_at <= ?
			ORDER BY rowid
			LIMIT ?
		 )`, now-PreparedSendExpiredRetentionSeconds, limit)
	if err != nil {
		return 0, fmt.Errorf("purge expired prepared sends batch: %w", err)
	}
	return result.RowsAffected()
}
