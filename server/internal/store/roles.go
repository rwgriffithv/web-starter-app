package store

import (
	"context"
	"database/sql"
	"strings"
)

type Role string

const (
	RoleAdmin Role = "admin"
	RoleGuest Role = "guest"
)

func (s *Store) UserRole(ctx context.Context, authSub string) (Role, error) {
	var role string
	err := s.db.QueryRowContext(ctx, "SELECT role FROM user_roles WHERE auth_sub = ?", authSub).Scan(&role)
	if err == sql.ErrNoRows {
		return RoleGuest, nil
	}
	if err != nil {
		return RoleGuest, err
	}
	return Role(role), nil
}

func (s *Store) SetUserRole(ctx context.Context, authSub string, role Role) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO user_roles (auth_sub, role) VALUES (?, ?)
		 ON CONFLICT(auth_sub) DO UPDATE SET role = excluded.role`, authSub, string(role))
	return err
}

func (s *Store) DeleteUserRole(ctx context.Context, authSub string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM user_roles WHERE auth_sub = ?", authSub)
	return err
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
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
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO verified_identities (auth_sub) VALUES (?)
		 ON CONFLICT(auth_sub) DO UPDATE SET verified_at = datetime('now')`, authSub)
	return err
}

func (s *Store) DeleteIdentityVerification(ctx context.Context, authSub string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM verified_identities WHERE auth_sub = ?", authSub)
	return err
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
		var sub, at string
		if err := rows.Scan(&sub, &at); err != nil {
			return nil, err
		}
		out[sub] = at
	}
	return out, rows.Err()
}

func (s *Store) SiteConfig(ctx context.Context, key string) (string, bool, error) {
	var value string
	err := s.db.QueryRowContext(ctx, "SELECT value FROM site_config WHERE key = ?", key).Scan(&value)
	if err == sql.ErrNoRows {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return value, true, nil
}

func (s *Store) SetSiteConfig(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx,
		"INSERT OR REPLACE INTO site_config (key, value) VALUES (?, ?)", key, value)
	return err
}

func (s *Store) InsertSiteConfigIfAbsent(ctx context.Context, key, value string) (bool, error) {
	result, err := s.db.ExecContext(ctx,
		"INSERT OR IGNORE INTO site_config (key, value) VALUES (?, ?)", key, value)
	if err != nil {
		return false, err
	}
	n, _ := result.RowsAffected()
	return n > 0, nil
}

func (s *Store) DeleteSiteConfig(ctx context.Context, key string) error {
	_, err := s.db.ExecContext(ctx, "DELETE FROM site_config WHERE key = ?", key)
	return err
}
