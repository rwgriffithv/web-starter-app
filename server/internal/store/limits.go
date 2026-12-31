package store

import (
	"context"
	"database/sql"
	"time"
)

// RateLimitResult is one shared fixed-window admission result computed from
// PostgreSQL time. Rejections update no row.
type RateLimitResult struct {
	Allowed           bool
	RetryAfterSeconds int
	ResetAt           time.Time
}

// HitUploadCapabilityLimit enforces the shared per-user upload-capability
// limit in one saturating statement using PostgreSQL server time. The effective
// ceiling and window come from the live service configuration passed by the
// caller, clamped to at least one. Requests already over the limit perform no
// row update.
func (s *Store) HitUploadCapabilityLimit(ctx context.Context, userSub string, limit, windowMillis int) (RateLimitResult, error) {
	if limit < 1 {
		limit = 1
	}
	if windowMillis < 1 {
		windowMillis = 60000
	}
	const query = `
WITH params AS (
  SELECT clock_timestamp() AS now_ts,
         $2::int AS lim,
         $3::bigint AS win_ms
), win AS (
  SELECT now_ts, lim, win_ms,
         to_timestamp(floor(extract(epoch FROM now_ts) * 1000 / win_ms::double precision) * win_ms::double precision / 1000.0) AS win_start
  FROM params
), attempt AS (
  INSERT INTO rate_limit_buckets (scope, key, window_start, window_end, count, updated_at)
  SELECT 'upload_capability', $1, win_start,
         win_start + (win_ms * interval '1 millisecond'), 1, now()
  FROM win
  ON CONFLICT (scope, key) DO UPDATE SET
    window_start = EXCLUDED.window_start,
    window_end = EXCLUDED.window_end,
    count = CASE
      WHEN rate_limit_buckets.window_end <= EXCLUDED.window_start THEN 1
      ELSE rate_limit_buckets.count + 1
    END,
    updated_at = now()
  WHERE rate_limit_buckets.window_end <= EXCLUDED.window_start
     OR rate_limit_buckets.count < (SELECT lim FROM win)
  RETURNING window_end
), result AS (
  SELECT COALESCE(
           (SELECT window_end FROM attempt),
           (SELECT window_end FROM rate_limit_buckets WHERE scope = 'upload_capability' AND key = $1)
         ) AS reset_at,
         (SELECT now_ts FROM win) AS now_ts
)
SELECT EXISTS(SELECT 1 FROM attempt) AS admitted,
       reset_at,
       GREATEST(1, COALESCE(CEIL(EXTRACT(EPOCH FROM (reset_at - now_ts))), 1)::int) AS retry_after
FROM result`
	var result RateLimitResult
	if err := s.db.QueryRowContext(ctx, query, userSub, limit, windowMillis).
		Scan(&result.Allowed, &result.ResetAt, &result.RetryAfterSeconds); err != nil {
		if err == sql.ErrNoRows {
			return RateLimitResult{}, err
		}
		return RateLimitResult{}, err
	}
	if result.Allowed {
		result.RetryAfterSeconds = 0
	}
	if result.RetryAfterSeconds < 1 && !result.Allowed {
		result.RetryAfterSeconds = 1
	}
	return result, nil
}
