package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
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
		if err := serve(); err != nil {
			slog.Error("server failed", "error", err)
			os.Exit(1)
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

func serve() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	st, err := store.Open(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer st.Close()

	authClient := clients.NewAuthClient(cfg.AuthServiceURL, cfg.AuthAPIToken, cfg.AuthClientID)
	app := apphttp.New(
		cfg, st,
		authClient,
		clients.NewMediaClient(cfg.MediaServiceURL, cfg.MediaAPIToken),
		clients.NewSpeechClient(cfg.SpeechServiceURL, cfg.SpeechAPIToken),
		clients.NewMessageClient(cfg.MessageServiceURL, cfg.MessageAPIToken, authClient),
	)
	server := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           app,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		slog.Info("app server listening", "addr", cfg.ListenAddr)
		errCh <- server.ListenAndServe()
	}()
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-stop:
		slog.Info("shutting down", "signal", sig.String())
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return server.Shutdown(ctx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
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
