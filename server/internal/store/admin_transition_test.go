package store

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/testdb"
)

func TestAdminRemovalLeaseAcquisitionIsBoundedByLockBudget(t *testing.T) {
	dsn := testdb.DSN(t)
	st := openTestStoreDSN(t, dsn)
	other := openTestStoreDSN(t, dsn)
	ctx := context.Background()

	held, err := st.AcquireAdminRemovalLease(ctx, "owner-a", "token-a")
	if err != nil {
		t.Fatalf("acquire held lease: %v", err)
	}
	defer st.ReleaseAdminRemovalLease(held)

	shortCtx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err = other.AcquireAdminRemovalLease(shortCtx, "owner-b", "token-b")
	elapsed := time.Since(start)
	if !errors.Is(err, ErrLockBusy) && !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("bounded acquire err = %v, want ErrLockBusy/deadline", err)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("bounded acquire took %s, want <= 2s", elapsed)
	}

	if err := st.ReleaseAdminRemovalLease(held); err != nil {
		t.Fatalf("release held lease: %v", err)
	}
	next, err := other.AcquireAdminRemovalLease(ctx, "owner-b", "token-b")
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	if err := other.ReleaseAdminRemovalLease(next); err != nil {
		t.Fatalf("release next lease: %v", err)
	}
}

func TestPreparedSendReserveConcurrentDeleteNeverErrors(t *testing.T) {
	st := openTestStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	base := ReservePreparedSendInput{
		AuthSub: "sub-a", Route: "send", IdempotencyKey: "delete-race",
		RequestHash: strings.Repeat("a", 64), ContentProtection: "plaintext",
		ContentEnvelope: "AAAA", TTLSeconds: 60,
	}
	stop := make(chan struct{})
	deleterErr := make(chan error, 1)
	var deleter sync.WaitGroup
	deleter.Add(1)
	go func() {
		defer deleter.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			if _, err := st.DB().ExecContext(ctx,
				`DELETE FROM message_prepared_sends
				 WHERE auth_sub = $1 AND route = $2 AND idempotency_key = $3`,
				base.AuthSub, base.Route, base.IdempotencyKey); err != nil {
				deleterErr <- err
				return
			}
			if _, err := st.DB().ExecContext(ctx,
				`INSERT INTO message_prepared_sends
				 (auth_sub, route, idempotency_key, request_hash, content_protection, content_envelope,
				  notification_path, created_at, expires_at)
				 VALUES ($1, $2, $3, $4, $5, $6, NULL,
				         now(), now() + make_interval(secs => $7))
				 ON CONFLICT (auth_sub, route, idempotency_key) DO NOTHING`,
				base.AuthSub, base.Route, base.IdempotencyKey, base.RequestHash,
				base.ContentProtection, base.ContentEnvelope, base.TTLSeconds); err != nil {
				deleterErr <- err
				return
			}
		}
	}()

	var wg sync.WaitGroup
	failures := make(chan string, 8)
	for worker := 0; worker < 4; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				input := base
				input.RequestHash = strings.Repeat("b", 64)
				if (worker+i)%2 == 0 {
					input.RequestHash = base.RequestHash
				}
				result, err := st.ReservePreparedSend(ctx, input)
				if err != nil {
					failures <- err.Error()
					return
				}
				switch result.Status {
				case "reserved", "reused", "conflict", "expired":
				default:
					failures <- "unexpected status " + result.Status
					return
				}
			}
		}(worker)
	}
	wg.Wait()
	close(stop)
	deleter.Wait()
	close(deleterErr)
	close(failures)
	if err := <-deleterErr; err != nil {
		t.Fatalf("concurrent delete/insert error: %v", err)
	}
	for failure := range failures {
		t.Fatalf("reserve error: %s", failure)
	}
}
