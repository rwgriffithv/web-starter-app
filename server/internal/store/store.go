package store

import (
	"context"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var schemaSQL string

type Store struct {
	db   *sql.DB
	path string
}

// DatabasePath converts DATABASE_URL (file:/path/to.db) into a filesystem path.
func DatabasePath(databaseURL string) (string, error) {
	if databaseURL == "" {
		return "", errors.New("DATABASE_URL is required")
	}
	path := strings.TrimPrefix(databaseURL, "file:")
	if idx := strings.IndexAny(path, "?#"); idx >= 0 {
		path = path[:idx]
	}
	if path == "" {
		return "", fmt.Errorf("invalid DATABASE_URL %q", databaseURL)
	}
	return path, nil
}

// Open opens the app-owned SQLite database with the shared pragma recipe.
// It creates the parent directory 0770 and keeps database files group-only.
func Open(databaseURL string) (*Store, error) {
	path, err := DatabasePath(databaseURL)
	if err != nil {
		return nil, err
	}
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0o770); err != nil {
			return nil, fmt.Errorf("create database directory: %w", err)
		}
		_ = os.Chmod(dir, 0o770)
	}
	oldMask := syscall.Umask(0o007)
	defer syscall.Umask(oldMask)

	dsn := "file:" + path + "?_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// Required by the app's SQLite recipe: one writer connection and explicit
	// pragmas (WAL, NORMAL, foreign keys, busy timeout).
	db.SetMaxOpenConns(1)
	for _, pragma := range []string{
		"PRAGMA journal_mode = WAL",
		"PRAGMA synchronous = NORMAL",
		"PRAGMA foreign_keys = ON",
		"PRAGMA busy_timeout = 5000",
	} {
		if _, err := db.Exec(pragma); err != nil {
			db.Close()
			return nil, fmt.Errorf("%s: %w", pragma, err)
		}
	}
	if _, err := db.Exec(schemaSQL); err != nil {
		db.Close()
		return nil, fmt.Errorf("apply schema: %w", err)
	}
	for _, file := range []string{path, path + "-wal", path + "-shm"} {
		if _, statErr := os.Stat(file); statErr == nil {
			_ = os.Chmod(file, 0o660)
		}
	}
	return &Store{db: db, path: path}, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) Path() string { return s.path }

func (s *Store) Ping(ctx context.Context) error {
	var one int
	return s.db.QueryRowContext(ctx, "SELECT 1").Scan(&one)
}

// WipeAuthKeyedData removes every auth-sub-keyed app row before an auth
// contract/data wipe is re-seeded. Non-auth-keyed site_config survives.
func (s *Store) WipeAuthKeyedData() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, table := range []string{
		"message_prepared_sends",
		"message_crypto_group_wraps",
		"message_crypto_backups",
		"message_crypto_identities",
		"verified_identities",
		"user_roles",
	} {
		if _, err := tx.Exec("DELETE FROM " + table); err != nil {
			return err
		}
	}
	return tx.Commit()
}
