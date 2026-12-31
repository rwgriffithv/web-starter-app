package store

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleGuest Role = "guest"
)

func (s *Store) UserRole(ctx context.Context, authSub string) (Role, error) {
	var role string
	err := s.db.QueryRowContext(ctx, "SELECT role FROM user_roles WHERE auth_sub = $1", authSub).Scan(&role)
	if err == sql.ErrNoRows {
		return RoleGuest, nil
	}
	if err != nil {
		return RoleGuest, err
	}
	return Role(role), nil
}

func (s *Store) SetUserRole(ctx context.Context, authSub string, role Role) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO user_roles (auth_sub, role) VALUES ($1, $2)
			 ON CONFLICT (auth_sub) DO UPDATE SET role = EXCLUDED.role`, authSub, string(role))
		return err
	})
}

func (s *Store) DeleteUserRole(ctx context.Context, authSub string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM user_roles WHERE auth_sub = $1", authSub)
		return err
	})
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	var b strings.Builder
	for i := 1; i <= n; i++ {
		if i > 1 {
			b.WriteByte(',')
		}
		b.WriteString(fmt.Sprintf("$%d", i))
	}
	return b.String()
}

func stringArgs(values []string) []any {
	args := make([]any, len(values))
	for i, v := range values {
		args[i] = v
	}
	return args
}

func (s *Store) UserRoles(ctx context.Context, authSubs []string) (map[string]Role, error) {
	out := map[string]Role{}
	if len(authSubs) == 0 {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx,
		"SELECT auth_sub, role FROM user_roles WHERE auth_sub IN ("+placeholders(len(authSubs))+")",
		stringArgs(authSubs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var sub, role string
		if err := rows.Scan(&sub, &role); err != nil {
			return nil, err
		}
		out[sub] = Role(role)
	}
	return out, rows.Err()
}

func (s *Store) AdminRoles(ctx context.Context) (map[string]Role, error) {
	rows, err := s.db.QueryContext(ctx, "SELECT auth_sub FROM user_roles WHERE role = 'admin'")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]Role{}
	for rows.Next() {
		var sub string
		if err := rows.Scan(&sub); err != nil {
			return nil, err
		}
		out[sub] = RoleAdmin
	}
	return out, rows.Err()
}

func (s *Store) MarkIdentityVerified(ctx context.Context, authSub string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO verified_identities (auth_sub) VALUES ($1)
			 ON CONFLICT (auth_sub) DO UPDATE SET verified_at = now()`, authSub)
		return err
	})
}

func (s *Store) DeleteIdentityVerification(ctx context.Context, authSub string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM verified_identities WHERE auth_sub = $1", authSub)
		return err
	})
}

func (s *Store) VerifiedIdentities(ctx context.Context, authSubs []string) (map[string]string, error) {
	out := map[string]string{}
	if len(authSubs) == 0 {
		return out, nil
	}
	rows, err := s.db.QueryContext(ctx,
		"SELECT auth_sub, verified_at FROM verified_identities WHERE auth_sub IN ("+placeholders(len(authSubs))+")",
		stringArgs(authSubs)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var sub string
		var at time.Time
		if err := rows.Scan(&sub, &at); err != nil {
			return nil, err
		}
		out[sub] = at.UTC().Format("2006-01-02T15:04:05.000Z")
	}
	return out, rows.Err()
}

func (s *Store) SiteConfig(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, "SELECT value FROM site_config WHERE key = $1", key).Scan(&value)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

func (s *Store) SetSiteConfig(ctx context.Context, key, value string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`INSERT INTO site_config (key, value) VALUES ($1, $2)
			 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, key, value)
		return err
	})
}

func (s *Store) InsertSiteConfigIfAbsent(ctx context.Context, key, value string) (bool, error) {
	var inserted bool
	err := s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		result, err := tx.ExecContext(ctx,
			"INSERT INTO site_config (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", key, value)
		if err != nil {
			return err
		}
		n, _ := result.RowsAffected()
		inserted = n > 0
		return nil
	})
	return inserted, err
}

func (s *Store) DeleteSiteConfig(ctx context.Context, key string) error {
	return s.withTx(ctx, 15*time.Second, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM site_config WHERE key = $1", key)
		return err
	})
}
