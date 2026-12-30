package http

import (
	"context"
	"time"
)

const (
	MaintenanceBatchSize                       = 100
	MaintenancePreparedSendMaxBatchesPerTick   = 10
	DefaultMaintenancePoll                     = 5 * time.Minute
	MaintenanceShutdownTimeout                 = 15 * time.Second
	maintenancePreparedSendFailureLogFieldCode = "purge_failed"
	maintenancePreparedSendTaskName            = "prepared_sends"
)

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

func (s *Server) runMaintenanceTick(ctx context.Context) error {
	s.maintenanceTickMu.Lock()
	defer s.maintenanceTickMu.Unlock()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	now := time.Now().Unix()
	if s.maintenanceNow != nil {
		now = s.maintenanceNow().Unix()
	}
	maxBatches := s.maintenanceMaxBatches
	if maxBatches <= 0 {
		maxBatches = MaintenancePreparedSendMaxBatchesPerTick
	}
	purge := s.maintenancePurge
	if purge == nil {
		purge = s.Store.PurgeExpiredPreparedSendsBatch
	}
	for batch := 0; batch < maxBatches; batch++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		deleted, err := purge(ctx, now, MaintenanceBatchSize)
		if err != nil {
			s.noteMaintenanceFailure(ctx, err)
			return err
		}
		if deleted < MaintenanceBatchSize {
			break
		}
	}
	s.resetMaintenanceFailure()
	return nil
}

func (s *Server) noteMaintenanceFailure(ctx context.Context, err error) {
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
	_ = err
}

func (s *Server) resetMaintenanceFailure() {
	s.maintenanceMu.Lock()
	s.maintenanceFailureLogged = false
	s.maintenanceMu.Unlock()
}
