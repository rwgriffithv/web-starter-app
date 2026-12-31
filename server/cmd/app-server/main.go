package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/rwgriffithv/web-starter-app/server/internal/clients"
	"github.com/rwgriffithv/web-starter-app/server/internal/config"
	apphttp "github.com/rwgriffithv/web-starter-app/server/internal/http"
	"github.com/rwgriffithv/web-starter-app/server/internal/seed"
	"github.com/rwgriffithv/web-starter-app/server/internal/store"
)

func main() {
	command := "serve"
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	switch command {
	case "serve":
		if code := serve(); code != 0 {
			os.Exit(code)
		}
	case "seed":
		bestEffort := len(os.Args) > 2 && os.Args[2] == "--best-effort"
		if err := seed.Run(context.Background(), seed.Options{BestEffort: bestEffort}); err != nil {
			fmt.Fprintln(os.Stderr, "[seed] failed:", err)
			os.Exit(1)
		}
	case "healthcheck":
		if err := healthcheck(); err != nil {
			fmt.Fprintln(os.Stderr, "[healthcheck] failed:", err)
			os.Exit(1)
		}
	default:
		fmt.Fprintf(os.Stderr, "usage: app-server [serve|seed [--best-effort]|healthcheck]\n")
		os.Exit(2)
	}
}

func newLogger(level string, out io.Writer) *slog.Logger {
	var slogLevel slog.Level
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		slogLevel = slog.LevelDebug
	case "warn":
		slogLevel = slog.LevelWarn
	case "error":
		slogLevel = slog.LevelError
	default:
		slogLevel = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(out, &slog.HandlerOptions{Level: slogLevel}))
}

func serve() int {
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "app-server:", err)
		return 1
	}
	logger := newLogger(cfg.LogLevel, os.Stdout)
	st, err := store.Open(context.Background(), store.Options{
		DSN:          cfg.DatabaseURL,
		MaxOpenConns: cfg.DatabaseMaxOpenConns,
		MaxIdleConns: cfg.DatabaseMaxIdleConns,
		LockMaxConns: cfg.DatabaseLockMaxConns,
	})
	if err != nil {
		logger.Error("failed to start", "err", err)
		return 1
	}
	if err := st.Startup(context.Background(), nil); err != nil {
		logger.Error("failed to start", "err", err)
		_ = st.Close()
		return 1
	}
	closeStore := true
	defer func() {
		if closeStore {
			_ = st.Close()
		}
	}()

	authClient := clients.NewAuthClient(cfg.AuthServiceURL, cfg.AuthAPIToken, cfg.AuthClientID)
	app := apphttp.New(
		cfg, st,
		authClient,
		clients.NewMediaClient(cfg.MediaServiceURL, cfg.MediaAPIToken),
		clients.NewSpeechClient(cfg.SpeechServiceURL, cfg.SpeechAPIToken),
		clients.NewMessageClient(cfg.MessageServiceURL, cfg.MessageAPIToken, authClient),
	)
	app.SetLogger(logger)
	if err := app.StartMaintenance(context.Background()); err != nil {
		logger.Error("failed to start", "err", err)
		closeStore = false
		return 1
	}
	server := apphttp.NewHTTPServer(cfg, app)
	errCh := make(chan error, 1)
	go func() {
		logger.Info("app server listening", "addr", cfg.ListenAddr)
		errCh <- server.ListenAndServe()
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-stop:
		logger.Info("shutting down", "signal", sig.String())
		httpCtx, cancelHTTP := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancelHTTP()
		shutdownErrCh := make(chan error, 1)
		go func() { shutdownErrCh <- server.Shutdown(httpCtx) }()
		maintenanceCtx, cancelMaintenance := context.WithTimeout(context.Background(), apphttp.MaintenanceShutdownTimeout)
		defer cancelMaintenance()
		maintenanceErr := app.ShutdownMaintenance(maintenanceCtx)
		shutdownErr := <-shutdownErrCh
		if shutdownErr != nil {
			logger.Error("shutdown failed", "err", shutdownErr)
			closeStore = false
			return 1
		}
		if maintenanceErr != nil {
			logger.Error("shutdown failed", "err", maintenanceErr)
			closeStore = false
			return 1
		}
		return 0
	case err := <-errCh:
		maintenanceCtx, cancelMaintenance := context.WithTimeout(context.Background(), apphttp.MaintenanceShutdownTimeout)
		maintenanceErr := app.ShutdownMaintenance(maintenanceCtx)
		cancelMaintenance()
		if maintenanceErr != nil {
			logger.Error("shutdown failed", "err", maintenanceErr)
			closeStore = false
			return 1
		}
		if errors.Is(err, http.ErrServerClosed) {
			return 0
		}
		logger.Error("server failed", "err", err)
		return 1
	}
}

func healthcheck() error {
	port := os.Getenv("APP_SERVER_PORT")
	if port == "" {
		port = "3000"
	}
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get("http://127.0.0.1:" + port + "/api/health")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("health endpoint returned %d", resp.StatusCode)
	}
	return nil
}
