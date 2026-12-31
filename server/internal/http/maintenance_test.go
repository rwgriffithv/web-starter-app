package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

type fakeMaintenanceStore struct {
	mu            sync.Mutex
	beginErr      error
	batchFn       func(ctx context.Context, limit int) (int64, error)
	finishErr     error
	acquireErr    error
	reconcileErr  error
	beginCalls    int
	batchLimits   []int
	finishErrText []string
	finishOwners  []string
}

func (f *fakeMaintenanceStore) AcquireLock(context.Context, store.LockClass, int64, time.Duration, bool) (*store.LockLease, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.acquireErr != nil {
		return nil, f.acquireErr
	}
	return nil, nil
}

func (f *fakeMaintenanceStore) ReconcileStaleMaintenanceRuns(context.Context) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return 0, f.reconcileErr
}

func (f *fakeMaintenanceStore) BeginMaintenanceRun(_ context.Context, owner, runID, claimToken string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.beginCalls++
	return f.beginErr
}

func (f *fakeMaintenanceStore) MaintenanceBatch(ctx context.Context, owner, runID, claimToken string, limit int) (int64, error) {
	f.mu.Lock()
	f.batchLimits = append(f.batchLimits, limit)
	fn := f.batchFn
	f.mu.Unlock()
	if fn == nil {
		return 0, nil
	}
	return fn(ctx, limit)
}

func (f *fakeMaintenanceStore) FinishMaintenanceRun(_ context.Context, owner, runID, claimToken, runErr string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.finishErrText = append(f.finishErrText, runErr)
	f.finishOwners = append(f.finishOwners, owner+"/"+runID+"/"+claimToken)
	return true, f.finishErr
}

func newMaintenanceTestApp(fake *fakeMaintenanceStore) *Server {
	return &Server{
		Logger:           slog.New(slog.NewTextHandler(io.Discard, nil)),
		maintenanceStore: fake,
		maintenanceIdentity: func() (string, string, string) {
			return "owner", "run", "token"
		},
	}
}

func TestMaintenanceTickUsesBoundedBatchesAndSafeFailureLog(t *testing.T) {
	var logBuf bytes.Buffer
	fake := &fakeMaintenanceStore{}
	app := newMaintenanceTestApp(fake)
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	app.maintenanceMaxBatches = 3

	var mu sync.Mutex
	calls := 0
	fail := false
	fake.batchFn = func(_ context.Context, limit int) (int64, error) {
		mu.Lock()
		defer mu.Unlock()
		calls++
		if limit != MaintenanceBatchSize {
			t.Fatalf("limit=%d, want %d", limit, MaintenanceBatchSize)
		}
		if fail {
			return 0, errors.New("raw busy detail should not be logged")
		}
		if calls < 3 {
			return MaintenanceBatchSize, nil
		}
		return 1, nil
	}

	if err := app.runMaintenanceTick(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if calls != 3 {
		t.Fatalf("calls = %d, want 3 (max batches)", calls)
	}
	fail = true
	mu.Unlock()

	// One warning per failure streak, with only safe fields.
	for i := 0; i < 2; i++ {
		if err := app.runMaintenanceTick(context.Background()); err == nil {
			t.Fatal("expected failure")
		}
	}
	if got := strings.Count(logBuf.String(), "app maintenance task failed"); got != 1 {
		t.Fatalf("failure streak logs = %d: %s", got, logBuf.String())
	}
	if strings.Contains(logBuf.String(), "raw busy detail") {
		t.Fatalf("log leaked raw error: %s", logBuf.String())
	}
	entry := decodeSingleLog(t, &logBuf)
	if entry["task"] != "prepared_sends" || entry["code"] != "purge_failed" {
		t.Fatalf("log entry = %+v", entry)
	}
	for key := range entry {
		switch key {
		case "time", "level", "msg", "task", "code":
		default:
			t.Fatalf("unexpected log field %q: %+v", key, entry)
		}
	}

	// Success resets the streak so a later failure logs once again.
	mu.Lock()
	fail = false
	calls = 0
	mu.Unlock()
	if err := app.runMaintenanceTick(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	fail = true
	mu.Unlock()
	if err := app.runMaintenanceTick(context.Background()); err == nil {
		t.Fatal("expected failure after reset")
	}
	if got := strings.Count(logBuf.String(), "app maintenance task failed"); got != 2 {
		t.Fatalf("failure streak reset logs = %d: %s", got, logBuf.String())
	}
	// Failed runs are finished with a generic error code, not raw details.
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.finishErrText) == 0 || fake.finishErrText[len(fake.finishErrText)-1] != "maintenance_failed" {
		t.Fatalf("finish error codes = %v", fake.finishErrText)
	}
}

func TestMaintenanceTickLeaderUnavailableSuppressesLog(t *testing.T) {
	fake := &fakeMaintenanceStore{acquireErr: store.ErrLockBusy}
	app := newMaintenanceTestApp(fake)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	if err := app.runMaintenanceTick(context.Background()); err != nil {
		t.Fatalf("busy leader error = %v", err)
	}
	if fake.beginCalls != 0 {
		t.Fatalf("begin calls = %d, want 0", fake.beginCalls)
	}
	if logBuf.Len() != 0 {
		t.Fatalf("busy leader logged: %s", logBuf.String())
	}
	fake.acquireErr = store.ErrLockReserveExhausted
	if err := app.runMaintenanceTick(context.Background()); err != nil {
		t.Fatalf("exhausted reserve error = %v", err)
	}
	if logBuf.Len() != 0 {
		t.Fatalf("exhausted reserve logged: %s", logBuf.String())
	}
}

func TestMaintenanceTickClaimLossFinishesWithSafeCode(t *testing.T) {
	fake := &fakeMaintenanceStore{}
	fake.batchFn = func(context.Context, int) (int64, error) {
		return 0, store.ErrMaintenanceClaimLost
	}
	app := newMaintenanceTestApp(fake)
	if err := app.runMaintenanceTick(context.Background()); !errors.Is(err, store.ErrMaintenanceClaimLost) {
		t.Fatalf("run error = %v", err)
	}
	fake.mu.Lock()
	defer fake.mu.Unlock()
	if len(fake.finishErrText) != 1 || fake.finishErrText[0] != "maintenance_claim_lost" {
		t.Fatalf("finish error codes = %v", fake.finishErrText)
	}
}

func TestMaintenanceTickSuppressesShutdownCancellationLog(t *testing.T) {
	fake := &fakeMaintenanceStore{}
	app := newMaintenanceTestApp(fake)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	fake.batchFn = func(ctx context.Context, _ int) (int64, error) {
		cancel()
		return 0, ctx.Err()
	}
	if err := app.runMaintenanceTick(ctx); err == nil {
		t.Fatal("expected cancellation error")
	}
	if logBuf.Len() != 0 {
		t.Fatalf("shutdown cancellation logged: %s", logBuf.String())
	}
}

func TestMaintenanceLifecycleIdempotentShutdownRetryAndNoDoubleStart(t *testing.T) {
	fake := &fakeMaintenanceStore{}
	started := make(chan struct{}, 4)
	release := make(chan struct{})
	var starts atomic.Int32
	fake.batchFn = func(_ context.Context, _ int) (int64, error) {
		if starts.Add(1) == 1 {
			started <- struct{}{}
			<-release
		}
		return 0, nil
	}
	app := newMaintenanceTestApp(fake)
	if err := app.StartMaintenance(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := app.StartMaintenance(context.Background()); err != nil {
		t.Fatalf("second StartMaintenance = %v", err)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("maintenance loop did not start")
	}

	shortCtx, cancelShort := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancelShort()
	if err := app.ShutdownMaintenance(shortCtx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("blocked shutdown error = %v, want deadline exceeded", err)
	}

	// A failed shutdown retains the handle: restart is a no-op, not a second loop.
	if err := app.StartMaintenance(context.Background()); err != nil {
		t.Fatalf("StartMaintenance while retained = %v", err)
	}
	close(release)
	waitCtx, cancelWait := context.WithTimeout(context.Background(), time.Second)
	defer cancelWait()
	if err := app.ShutdownMaintenance(waitCtx); err != nil {
		t.Fatalf("retry shutdown = %v", err)
	}
	if got := starts.Load(); got != 1 {
		t.Fatalf("maintenance started %d times, want 1", got)
	}
	if err := app.ShutdownMaintenance(waitCtx); err != nil {
		t.Fatalf("idempotent shutdown = %v", err)
	}
}

func TestMaintenanceFailureLogOverridesRepeatedConcurrentTicks(t *testing.T) {
	fake := &fakeMaintenanceStore{}
	fake.batchFn = func(context.Context, int) (int64, error) {
		return 0, errors.New("failure")
	}
	app := newMaintenanceTestApp(fake)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = app.runMaintenanceTick(context.Background())
		}()
	}
	wg.Wait()
	lines := strings.Split(strings.TrimSpace(logBuf.String()), "\n")
	if len(lines) != 1 {
		t.Fatalf("expected one log across concurrent failures, got %q", logBuf.String())
	}
	var entry map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &entry); err != nil {
		t.Fatal(err)
	}
	if entry["msg"] != "app maintenance task failed" {
		t.Fatalf("log entry = %+v", entry)
	}
}
