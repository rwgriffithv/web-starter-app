package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

const (
	adminRemovalLockTimeout = 5 * time.Second
	adminRemovalLeaseTTL    = 15 * time.Second
)

// AdminRemovalLease is one held cross-replica usable->unusable admin
// transition lease: a session advisory lock on a dedicated reserve connection
// paired with a durable DB-time fencing row.
type AdminRemovalLease struct {
	ClaimToken string
	PID        int32
	lock       *LockLease
}

// AcquireAdminRemovalLease serializes admin role/usable-state transitions
// across replicas. Acquisition is bounded to 5s lock_timeout; an expired
// paused holder's lease is revoked and its backend terminated before retry.
// The durable row records the new fencing token with a 15s lease evaluated by
// PostgreSQL time.
func (s *Store) AcquireAdminRemovalLease(ctx context.Context, owner, claimToken string) (*AdminRemovalLease, error) {
	deadline := time.Now().Add(adminRemovalLockTimeout)
	if existing, ok := ctx.Deadline(); ok && existing.Before(deadline) {
		deadline = existing
	}
	var held *LockLease
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return nil, ErrLockBusy
		}
		// Evict an already-expired paused holder before waiting on its
		// session lock so a frozen replica cannot wedge transitions.
		evictedBeforeWait, evictErr := s.revokeExpiredAdminRemovalLease(ctx)
		if evictErr != nil {
			return nil, evictErr
		}
		_ = evictedBeforeWait
		lease, err := s.AcquireLock(ctx, LockClassMaintenance, AdminRemovalLockKey, remaining, false)
		if err == nil {
			held = lease
			break
		}
		if !errors.Is(err, ErrLockBusy) {
			return nil, err
		}
		evicted, evictErr := s.revokeExpiredAdminRemovalLease(ctx)
		if evictErr != nil {
			return nil, evictErr
		}
		if !evicted {
			return nil, ErrLockBusy
		}
	}
	pid := held.PID()
	err := s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO admin_removal_lease (id, owner, claim_token, lease_expires_at, holder_backend_pid, updated_at)
			 VALUES (1, $1, $2, now() + make_interval(secs => $3), $4, now())
			 ON CONFLICT (id) DO UPDATE SET
			   owner = EXCLUDED.owner,
			   claim_token = EXCLUDED.claim_token,
			   lease_expires_at = EXCLUDED.lease_expires_at,
			   holder_backend_pid = EXCLUDED.holder_backend_pid,
			   updated_at = now()`,
			owner, claimToken, adminRemovalLeaseTTL.Seconds(), int64(pid))
		return err
	})
	if err != nil {
		_ = held.Release()
		return nil, err
	}
	return &AdminRemovalLease{ClaimToken: claimToken, PID: pid, lock: held}, nil
}

func (s *Store) revokeExpiredAdminRemovalLease(ctx context.Context) (bool, error) {
	var pid sql.NullInt64
	evicted := false
	err := s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx,
			`SELECT holder_backend_pid
			 FROM admin_removal_lease
			 WHERE id = 1
			   AND lease_expires_at IS NOT NULL
			   AND lease_expires_at <= now()
			 FOR UPDATE`).Scan(&pid)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE admin_removal_lease
			 SET owner = '', claim_token = md5(random()::text || clock_timestamp()::text),
			     lease_expires_at = NULL, holder_backend_pid = NULL, updated_at = now()
			 WHERE id = 1`); err != nil {
			return err
		}
		evicted = true
		return nil
	})
	if err != nil {
		return false, err
	}
	if !evicted {
		return false, nil
	}
	if pid.Valid && pid.Int64 > 0 {
		_, _ = s.db.ExecContext(ctx, `SELECT pg_terminate_backend($1)`, pid.Int64)
	}
	return true, nil
}

// ReleaseAdminRemovalLease clears the fencing row only when this lease still
// owns it, then releases the dedicated advisory-lock connection.
func (s *Store) ReleaseAdminRemovalLease(lease *AdminRemovalLease) error {
	if lease == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = s.db.ExecContext(ctx,
		`UPDATE admin_removal_lease
		 SET owner = '', claim_token = '', lease_expires_at = NULL, holder_backend_pid = NULL, updated_at = now()
		 WHERE id = 1 AND claim_token = $1`, lease.ClaimToken)
	return lease.lock.Release()
}

// FencedTransitionCheck verifies the durable lease token is still current and
// unexpired using PostgreSQL time.
func (s *Store) FencedTransitionCheck(ctx context.Context, claimToken string) error {
	var one int
	err := s.db.QueryRowContext(ctx,
		`SELECT 1 FROM admin_removal_lease
		 WHERE id = 1 AND claim_token = $1 AND lease_expires_at > now()`, claimToken).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrAdminLeaseLost
	}
	return err
}

// DeleteUserRoleAndVerificationFenced locks and re-checks the durable admin
// transition fencing token in the same transaction as the local role/verify
// cleanup.
func (s *Store) DeleteUserRoleAndVerificationFenced(ctx context.Context, claimToken, authSub string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		var one int
		err := tx.QueryRowContext(ctx,
			`SELECT 1 FROM admin_removal_lease
			 WHERE id = 1 AND claim_token = $1 AND lease_expires_at > now()
			 FOR UPDATE`, claimToken).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrAdminLeaseLost
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM user_roles WHERE auth_sub = $1", authSub); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM verified_identities WHERE auth_sub = $1", authSub); err != nil {
			return err
		}
		return nil
	})
}
