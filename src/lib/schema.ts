export const DDL = `
  CREATE TABLE IF NOT EXISTS user_roles (
    auth_sub TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'guest' CHECK(role IN ('admin', 'guest')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;

  CREATE TABLE IF NOT EXISTS verified_identities (
    auth_sub TEXT PRIMARY KEY,
    verified_at TEXT NOT NULL DEFAULT (datetime('now'))
  ) STRICT;

  CREATE TABLE IF NOT EXISTS site_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
`;
