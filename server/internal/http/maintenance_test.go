package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestMaintenanceTickUsesBoundedBatchesAndSafeFailureLog(t *testing.T) {
	app := newHTTPTestServer(t, "", nil)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	fixedNow := time.Unix(1_700_000_000, 0)
	app.maintenanceNow = func() time.Time { return fixedNow }
	app.maintenanceMaxBatches = 3

	var mu sync.Mutex
	calls := 0
	fail := false
	app.maintenancePurge = func(_ context.Context, now int64, limit int) (int64, error) {
		mu.Lock()
		defer mu.Unlock()
		calls++
		if now != fixedNow.Unix() || limit != MaintenanceBatchSize {
			t.Fatalf("purge args now=%d limit=%d", now, limit)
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
}

func TestMaintenanceTickSuppressesShutdownCancellationLog(t *testing.T) {
	app := newHTTPTestServer(t, "", nil)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	app.maintenancePurge = func(ctx context.Context, _ int64, _ int) (int64, error) {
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
	app := newHTTPTestServer(t, "", nil)
	started := make(chan struct{}, 4)
	release := make(chan struct{})
	var starts atomic.Int32
	app.maintenancePurge = func(_ context.Context, _ int64, _ int) (int64, error) {
		if starts.Add(1) == 1 {
			started <- struct{}{}
			<-release
		}
		return 0, nil
	}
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
	app := newHTTPTestServer(t, "", nil)
	var logBuf bytes.Buffer
	app.SetLogger(slog.New(slog.NewJSONHandler(&logBuf, nil)))
	app.maintenancePurge = func(context.Context, int64, int) (int64, error) {
		return 0, errors.New("failure")
	}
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
