package store

import (
	"context"
	"database/sql"
	"errors"
)

// SiteConfigMany reads several keys in one query.
func (s *Store) SiteConfigMany(ctx context.Context, keys []string) (map[string]string, error) {
	out := map[string]string{}
	if len(keys) == 0 {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx,
		"SELECT key, value FROM site_config WHERE key IN ("+placeholders(len(keys))+")",
		stringArgs(keys)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, err
		}
		out[key] = value
	}
	return out, rows.Err()
}

// SetSiteConfigMany atomically replaces multiple site_config keys.
func (s *Store) SetSiteConfigMany(ctx context.Context, values map[string]string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for key, value := range values {
		if _, err := tx.ExecContext(ctx,
			"INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)", key, value); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// TransactSiteConfig runs a read-modify-write transaction for one config key.
// The mutator returns the next value and whether to write it. Returning an
// error rolls back the transaction.
func (s *Store) TransactSiteConfig(ctx context.Context, key string, fn func(current string, present bool) (next string, write bool, err error)) (string, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var current string
	err = tx.QueryRowContext(ctx, "SELECT value FROM site_config WHERE key = ?", key).Scan(&current)
	present := err == nil
	if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	next, write, err := fn(current, present)
	if err != nil {
		return "", err
	}
	if write {
		if _, err := tx.ExecContext(ctx,
			"INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)", key, next); err != nil {
			return "", err
		}
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return next, nil
}

var ErrNoChange = errors.New("no change")
