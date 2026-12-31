package http

import (
	"context"
	"errors"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

const (
	MaintenanceBatchSize                       = 100
	MaintenancePreparedSendMaxBatchesPerTick   = 10
	DefaultMaintenancePoll                     = 5 * time.Minute
	MaintenanceShutdownTimeout                 = 15 * time.Second
	maintenancePreparedSendFailureLogFieldCode = "purge_failed"
	maintenancePreparedSendTaskName            = "prepared_sends"
)

type maintenanceStore interface {
	AcquireLock(ctx context.Context, class store.LockClass, key int64, timeout time.Duration, tryOnly bool) (*store.LockLease, error)
	ReconcileStaleMaintenanceRuns(ctx context.Context) (int64, error)
	BeginMaintenanceRun(ctx context.Context, owner, runID, claimToken string) error
	MaintenanceBatch(ctx context.Context, owner, runID, claimToken string, limit int) (int64, error)
	FinishMaintenanceRun(ctx context.Context, owner, runID, claimToken, runErr string) (bool, error)
}

type maintenanceHandle struct {
	cancel context.CancelFunc
	done   chan struct{}
}

// StartMaintenance starts the single bounded parent maintenance loop. It is
// idempotent while a handle is retained, including after a failed shutdown.
func (s *Server) StartMaintenance(ctx context.Context) error {
	s.maintenanceMu.Lock()
	defer s.maintenanceMu.Unlock()
	if s.maintenance != nil {
		return nil
	}
	loopCtx, cancel := context.WithCancel(ctx)
	handle := &maintenanceHandle{cancel: cancel, done: make(chan struct{})}
	s.maintenance = handle
	go func() {
		defer close(handle.done)
		s.maintenanceLoop(loopCtx)
	}()
	return nil
}

// ShutdownMaintenance cancels and waits for the maintenance loop. A failed
// wait retains the handle so callers can retry without double-starting.
func (s *Server) ShutdownMaintenance(ctx context.Context) error {
	s.maintenanceMu.Lock()
	handle := s.maintenance
	s.maintenanceMu.Unlock()
	if handle == nil {
		return nil
	}
	handle.cancel()
	select {
	case <-handle.done:
		s.maintenanceMu.Lock()
		if s.maintenance == handle {
			s.maintenance = nil
		}
		s.maintenanceMu.Unlock()
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) maintenanceLoop(ctx context.Context) {
	poll := s.maintenancePoll
	if poll <= 0 {
		poll = DefaultMaintenancePoll
	}
	ticker := time.NewTicker(poll)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		_ = s.runMaintenanceTick(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Server) maintenanceCoordinator() maintenanceStore {
	if s.maintenanceStore != nil {
		return s.maintenanceStore
	}
	return s.Store
}

func (s *Server) runMaintenanceTick(ctx context.Context) error {
	s.maintenanceTickMu.Lock()
	defer s.maintenanceTickMu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	coordinator := s.maintenanceCoordinator()
	if coordinator == nil {
		return errors.New("maintenance store unavailable")
	}
	lease, err := coordinator.AcquireLock(ctx, store.LockClassMaintenance, store.GCLeaderLockKey, 0, true)
	if err != nil {
		if errors.Is(err, store.ErrLockBusy) || errors.Is(err, store.ErrLockReserveExhausted) {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		s.noteMaintenanceFailure(ctx)
		return err
	}
	if lease != nil {
		defer func() { _ = lease.Release() }()
	}
	owner, token := newAdminTransitionIdentity()
	_, runID := newAdminTransitionIdentity()
	if s.maintenanceIdentity != nil {
		owner, runID, token = s.maintenanceIdentity()
	}
	if _, err := coordinator.ReconcileStaleMaintenanceRuns(ctx); err != nil {
		s.noteMaintenanceFailure(ctx)
		return err
	}
	if err := coordinator.BeginMaintenanceRun(ctx, owner, runID, token); err != nil {
		if errors.Is(err, store.ErrMaintenanceAlreadyRunning) {
			return nil
		}
		s.noteMaintenanceFailure(ctx)
		return err
	}
	maxBatches := s.maintenanceMaxBatches
	if maxBatches <= 0 {
		maxBatches = MaintenancePreparedSendMaxBatchesPerTick
	}
	var runErr error
	for batch := 0; batch < maxBatches; batch++ {
		if ctx.Err() != nil {
			runErr = ctx.Err()
			break
		}
		deleted, err := coordinator.MaintenanceBatch(ctx, owner, runID, token, MaintenanceBatchSize)
		if err != nil {
			runErr = err
			break
		}
		if deleted < MaintenanceBatchSize {
			break
		}
	}
	runErrText := ""
	if runErr != nil {
		runErrText = "maintenance_failed"
		if errors.Is(runErr, store.ErrMaintenanceClaimLost) {
			runErrText = "maintenance_claim_lost"
		}
	}
	finishCtx := ctx
	var finishCancel context.CancelFunc
	if ctx.Err() != nil {
		finishCtx, finishCancel = context.WithTimeout(context.Background(), 3*time.Second)
		defer finishCancel()
	}
	if _, finishErr := coordinator.FinishMaintenanceRun(finishCtx, owner, runID, token, runErrText); finishErr != nil && runErr == nil {
		runErr = finishErr
	}
	if runErr != nil {
		s.noteMaintenanceFailure(ctx)
		return runErr
	}
	s.resetMaintenanceFailure()
	return nil
}

func (s *Server) noteMaintenanceFailure(ctx context.Context) {
	if ctx.Err() != nil {
		return
	}
	s.maintenanceMu.Lock()
	alreadyLogged := s.maintenanceFailureLogged
	s.maintenanceFailureLogged = true
	s.maintenanceMu.Unlock()
	if alreadyLogged {
		return
	}
	s.Logger.Warn("app maintenance task failed",
		"task", maintenancePreparedSendTaskName,
		"code", maintenancePreparedSendFailureLogFieldCode)
}

func (s *Server) resetMaintenanceFailure() {
	s.maintenanceMu.Lock()
	s.maintenanceFailureLogged = false
	s.maintenanceMu.Unlock()
}
