package store

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/stdlib"
)

//go:embed schema.sql
var schemaSQL string

// Options configures the PostgreSQL query pool and bounded lock reserve.
type Options struct {
	DSN          string
	MaxOpenConns int
	MaxIdleConns int
	LockMaxConns int
}

const (
	defaultMaxOpenConns = 8
	defaultMaxIdleConns = 2
	defaultLockMaxConns = 8

	poolMaxLifetime    = 5 * time.Minute
	poolMaxIdleTime    = 30 * time.Second
	healthCheckPeriod  = 15 * time.Second
	startupDDLBudget   = 2 * time.Minute
	startupLockTimeout = 30 * time.Second
)

var (
	// ErrLockBusy reports that a bounded advisory lock could not be acquired.
	ErrLockBusy = errors.New("advisory lock busy")
	// ErrLockReserveExhausted reports that every slot in the requested lock
	// reserve class is in use.
	ErrLockReserveExhausted = errors.New("lock reserve exhausted")
	// ErrMaintenanceAlreadyRunning reports an unexpired maintenance run row.
	ErrMaintenanceAlreadyRunning = errors.New("maintenance already running")
	// ErrMaintenanceClaimLost reports a revoked/fenced maintenance token.
	ErrMaintenanceClaimLost = errors.New("maintenance claim lost")
	// ErrAdminLeaseLost reports a revoked/fenced admin transition lease.
	ErrAdminLeaseLost = errors.New("admin removal lease lost")
)

type Store struct {
	db         *sql.DB
	baseConfig *pgx.ConnConfig
	locks      *LockReserve

	healthMu   sync.Mutex
	healthConn *pgx.Conn
	closeOnce  sync.Once
	closeCh    chan struct{}
}

// Open connects to PostgreSQL with the shared pool recipe. Callers invoke
// Startup before serving to initialize the current-shape schema under the
// fixed startup advisory lock.
func Open(ctx context.Context, opts Options) (*Store, error) {
	if strings.TrimSpace(opts.DSN) == "" {
		return nil, errors.New("DATABASE_URL is required")
	}
	if opts.MaxOpenConns <= 0 {
		opts.MaxOpenConns = defaultMaxOpenConns
	}
	if opts.MaxIdleConns <= 0 {
		opts.MaxIdleConns = defaultMaxIdleConns
	}
	if opts.MaxIdleConns > opts.MaxOpenConns {
		return nil, errors.New("DATABASE_MAX_IDLE_CONNS must not exceed DATABASE_MAX_OPEN_CONNS")
	}
	if opts.LockMaxConns <= 0 {
		opts.LockMaxConns = defaultLockMaxConns
	}
	config, err := pgx.ParseConfig(opts.DSN)
	if err != nil {
		return nil, fmt.Errorf("parse DATABASE_URL: %w", err)
	}
	if config.RuntimeParams == nil {
		config.RuntimeParams = map[string]string{}
	}
	config.RuntimeParams["idle_in_transaction_session_timeout"] = "30000"
	if config.RuntimeParams["application_name"] == "" {
		config.RuntimeParams["application_name"] = "app-server"
	}
	db := stdlib.OpenDB(*config)
	db.SetMaxOpenConns(opts.MaxOpenConns)
	db.SetMaxIdleConns(opts.MaxIdleConns)
	db.SetConnMaxLifetime(poolMaxLifetime)
	db.SetConnMaxIdleTime(poolMaxIdleTime)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("connect database: %w", err)
	}
	lockConfig := config.Copy()
	if lockConfig.RuntimeParams == nil {
		lockConfig.RuntimeParams = map[string]string{}
	}
	lockConfig.RuntimeParams["tcp_keepalives_idle"] = "30"
	lockConfig.RuntimeParams["tcp_keepalives_interval"] = "10"
	lockConfig.RuntimeParams["tcp_keepalives_count"] = "3"
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	lockConfig.DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
		return dialer.DialContext(ctx, network, addr)
	}
	s := &Store{
		db:         db,
		baseConfig: config,
		locks:      newLockReserve(lockConfig, opts.LockMaxConns),
		closeCh:    make(chan struct{}),
	}
	go s.healthLoop()
	return s, nil
}

func (s *Store) Close() error {
	s.closeOnce.Do(func() { close(s.closeCh) })
	s.healthMu.Lock()
	if s.healthConn != nil {
		_ = s.healthConn.Close(context.Background())
		s.healthConn = nil
	}
	s.healthMu.Unlock()
	s.locks.close()
	return s.db.Close()
}

func (s *Store) DB() *sql.DB { return s.db }

// Startup runs current-shape schema DDL in one transaction under the fixed
// startup advisory lock, with bounded retry inside the 2 minute DDL budget.
func (s *Store) Startup(ctx context.Context, seed func(context.Context, *sql.Tx) error) error {
	budgetCtx, cancel := context.WithTimeout(ctx, startupDDLBudget)
	defer cancel()
	delay := 150 * time.Millisecond
	var lastErr error
	for {
		err := s.startupOnce(budgetCtx, seed)
		if err == nil {
			return nil
		}
		lastErr = err
		if budgetCtx.Err() != nil || !retryableStartupError(err) {
			return fmt.Errorf("startup database initialization failed: %w", err)
		}
		remaining := time.Until(deadlineOf(budgetCtx))
		if remaining <= 0 {
			return fmt.Errorf("startup database initialization budget exhausted: %w", lastErr)
		}
		jitter := time.Duration(time.Now().UnixNano() % int64(delay/2+1))
		sleep := delay + jitter
		if sleep > remaining {
			sleep = remaining
		}
		timer := time.NewTimer(sleep)
		select {
		case <-budgetCtx.Done():
			timer.Stop()
			return fmt.Errorf("startup database initialization budget exhausted: %w", lastErr)
		case <-timer.C:
		}
		delay *= 2
		if delay > 5*time.Second {
			delay = 5 * time.Second
		}
	}
}

func deadlineOf(ctx context.Context) time.Time {
	if deadline, ok := ctx.Deadline(); ok {
		return deadline
	}
	return time.Now()
}

func (s *Store) startupOnce(ctx context.Context, seed func(context.Context, *sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `SET LOCAL lock_timeout = '30s'`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `SET LOCAL statement_timeout = '60s'`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1)`, StartupLockKey); err != nil {
		return err
	}
	for _, statement := range splitStatements(schemaSQL) {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return fmt.Errorf("schema statement failed: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO maintenance_status (id) VALUES (1) ON CONFLICT (id) DO NOTHING`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO admin_removal_lease (id) VALUES (1) ON CONFLICT (id) DO NOTHING`); err != nil {
		return err
	}
	if seed != nil {
		if err := seed(ctx, tx); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func splitStatements(raw string) []string {
	parts := strings.Split(raw, ";")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func retryableStartupError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return false
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		if pgErr.Code == "55P03" || pgErr.Code == "40P01" || pgErr.Code == "40001" {
			return true
		}
		if strings.HasPrefix(pgErr.Code, "08") {
			return true
		}
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	var connectErr *pgconn.ConnectError
	if errors.As(err, &connectErr) {
		return true
	}
	return false
}

func (s *Store) healthLoop() {
	ticker := time.NewTicker(healthCheckPeriod)
	defer ticker.Stop()
	for {
		select {
		case <-s.closeCh:
			return
		case <-ticker.C:
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = s.Ping(ctx)
			cancel()
		}
	}
}

// Ping checks PostgreSQL over a dedicated health connection outside the query
// pool so pool exhaustion does not make readiness fail.
func (s *Store) Ping(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	s.healthMu.Lock()
	defer s.healthMu.Unlock()
	if s.healthConn != nil {
		if err := s.healthConn.Ping(ctx); err == nil {
			return nil
		}
		_ = s.healthConn.Close(context.Background())
		s.healthConn = nil
	}
	conn, err := pgx.ConnectConfig(ctx, s.baseConfig.Copy())
	if err != nil {
		return err
	}
	if err := conn.Ping(ctx); err != nil {
		_ = conn.Close(context.Background())
		return err
	}
	s.healthConn = conn
	return nil
}

// Now returns PostgreSQL server time as epoch seconds.
func (s *Store) Now(ctx context.Context) (int64, error) {
	var now int64
	err := s.db.QueryRowContext(ctx, `SELECT EXTRACT(EPOCH FROM now())::bigint`).Scan(&now)
	return now, err
}

// IsUnavailable reports whether err is a DB-unavailability class error that
// protected paths fail closed on with 503.
func IsUnavailable(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return strings.HasPrefix(pgErr.Code, "08") || pgErr.Code == "57P01" ||
			pgErr.Code == "57P02" || pgErr.Code == "57P03"
	}
	var connectErr *pgconn.ConnectError
	if errors.As(err, &connectErr) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)
}

func IsUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func setTxTimeouts(ctx context.Context, tx *sql.Tx, statementTimeout time.Duration) error {
	if _, err := tx.ExecContext(ctx, `SET LOCAL lock_timeout = '5s'`); err != nil {
		return err
	}
	if statementTimeout <= 0 {
		statementTimeout = 15 * time.Second
	}
	_, err := tx.ExecContext(ctx, fmt.Sprintf("SET LOCAL statement_timeout = '%dms'", statementTimeout.Milliseconds()))
	return err
}

// withTx runs fn in one transaction with the standard row-lock timeouts.
func (s *Store) withTx(ctx context.Context, statementTimeout time.Duration, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := setTxTimeouts(ctx, tx, statementTimeout); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// WipeAuthKeyedData removes every auth-sub-keyed app row in one transaction
// before an auth contract/data wipe is re-seeded. Non-auth-keyed site_config
// survives.
func (s *Store) WipeAuthKeyedData() error {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		for _, table := range []string{
			"message_prepared_sends",
			"message_crypto_group_wraps",
			"message_crypto_backups",
			"message_crypto_identities",
			"verified_identities",
			"user_roles",
		} {
			if _, err := tx.ExecContext(ctx, "DELETE FROM "+table); err != nil {
				return err
			}
		}
		return nil
	})
}
