package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const maintenanceStaleSeconds = 60

// BeginMaintenanceRun starts a durable maintenance run under a fresh fencing
// token. A stale owner is reconciled only after its 60s lease expires.
func (s *Store) BeginMaintenanceRun(ctx context.Context, owner, runID, claimToken string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO maintenance_status (id) VALUES (1) ON CONFLICT (id) DO NOTHING`); err != nil {
			return err
		}
		var currentToken string
		var leaseExpired, active bool
		err := tx.QueryRowContext(ctx,
			`SELECT claim_token,
			        COALESCE(lease_expires_at <= now(), true),
			        claim_token <> '' AND COALESCE(lease_expires_at > now(), false)
			 FROM maintenance_status WHERE id = 1 FOR UPDATE`).Scan(&currentToken, &leaseExpired, &active)
		if err != nil {
			return err
		}
		if active && currentToken != "" {
			return ErrMaintenanceAlreadyRunning
		}
		stale := currentToken != "" && leaseExpired
		failuresIncrement := 0
		lastError := ""
		if stale {
			failuresIncrement = 1
			lastError = "interrupted: stale owner"
		}
		_, err = tx.ExecContext(ctx,
			`UPDATE maintenance_status
			 SET owner = $1, run_id = $2, claim_token = $3,
			     lease_expires_at = now() + make_interval(secs => $4),
			     heartbeat_at = now(), last_run_at = now(),
			     last_error = CASE WHEN $5 = '' THEN last_error ELSE $5 END,
			     runs = runs + 1,
			     failures = failures + $6,
			     updated_at = now()
			 WHERE id = 1`,
			owner, runID, claimToken, maintenanceStaleSeconds, lastError, failuresIncrement)
		return err
	})
}

// MaintenanceBatch re-checks the fencing token in the same transaction as one
// bounded delete batch for prepared sends and expired rate-limit buckets.
func (s *Store) MaintenanceBatch(ctx context.Context, owner, runID, claimToken string, limit int) (int64, error) {
	if limit <= 0 {
		limit = 100
	}
	if limit > preparedSendPurgeMaxBatchSize {
		limit = preparedSendPurgeMaxBatchSize
	}
	var deletedPrepared, deletedLimits int64
	err := s.withTx(ctx, 30*time.Second, func(tx *sql.Tx) error {
		var one int
		err := tx.QueryRowContext(ctx,
			`SELECT 1 FROM maintenance_status
			 WHERE id = 1 AND owner = $1 AND run_id = $2 AND claim_token = $3
			   AND lease_expires_at > now()
			 FOR UPDATE`, owner, runID, claimToken).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrMaintenanceClaimLost
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE maintenance_status
			 SET heartbeat_at = now(),
			     lease_expires_at = now() + make_interval(secs => $2),
			     updated_at = now()
			 WHERE id = 1 AND claim_token = $1`,
			claimToken, maintenanceStaleSeconds); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx,
			`DELETE FROM message_prepared_sends
			 WHERE (auth_sub, route, idempotency_key) IN (
			   SELECT auth_sub, route, idempotency_key FROM message_prepared_sends
			   WHERE expires_at <= now() - make_interval(secs => $1)
			   ORDER BY expires_at, auth_sub, route, idempotency_key
			   LIMIT $2
			 )`, PreparedSendExpiredRetentionSeconds, limit)
		if err != nil {
			return err
		}
		deletedPrepared, _ = result.RowsAffected()
		result, err = tx.ExecContext(ctx,
			`DELETE FROM rate_limit_buckets
			 WHERE (scope, key) IN (
			   SELECT scope, key FROM rate_limit_buckets
			   WHERE window_end < now() - interval '60 seconds'
			   ORDER BY window_end, scope, key
			   LIMIT $1
			 )`, limit)
		if err != nil {
			return err
		}
		deletedLimits, _ = result.RowsAffected()
		_, err = tx.ExecContext(ctx,
			`UPDATE maintenance_status
			 SET prepared_sends_pruned = prepared_sends_pruned + $2,
			     rate_limit_buckets_pruned = rate_limit_buckets_pruned + $3
			 WHERE id = 1 AND claim_token = $1`,
			claimToken, deletedPrepared, deletedLimits)
		return err
	})
	if err != nil {
		return 0, err
	}
	return deletedPrepared + deletedLimits, nil
}

// FinishMaintenanceRun records success/failure and clears the active token.
func (s *Store) FinishMaintenanceRun(ctx context.Context, owner, runID, claimToken, runErr string) (bool, error) {
	success := runErr == ""
	result, err := s.db.ExecContext(ctx,
		`UPDATE maintenance_status
		 SET owner = '', run_id = '', claim_token = '',
		     lease_expires_at = NULL, heartbeat_at = NULL,
		     last_success_at = CASE WHEN $4 THEN now() ELSE last_success_at END,
		     last_error = CASE WHEN $4 THEN '' ELSE $5 END,
		     failures = failures + CASE WHEN $4 THEN 0 ELSE 1 END,
		     updated_at = now()
		 WHERE id = 1 AND owner = $1 AND run_id = $2 AND claim_token = $3`,
		owner, runID, claimToken, success, runErr)
	if err != nil {
		return false, err
	}
	affected, err := result.RowsAffected()
	return affected > 0, err
}

// ReconcileStaleMaintenanceRuns marks an expired owner's run interrupted only
// after the 60s stale threshold and rotates its fencing token.
func (s *Store) ReconcileStaleMaintenanceRuns(ctx context.Context) (int64, error) {
	result, err := s.db.ExecContext(ctx,
		`UPDATE maintenance_status
		 SET failures = failures + 1,
		     last_error = 'interrupted: stale owner',
		     claim_token = md5(random()::text || clock_timestamp()::text || run_id),
		     lease_expires_at = NULL, heartbeat_at = NULL,
		     updated_at = now()
		 WHERE id = 1 AND claim_token <> ''
		   AND lease_expires_at IS NOT NULL
		   AND lease_expires_at <= now()`)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}
