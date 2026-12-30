# Database Layer

- **Date:** 2026-12-29
- **Scope:** App-owned SQLite schema, connection management, and query patterns

## Technology

The app server owns a SQLite database in `server/internal/store/` using the
pure-Go `modernc.org/sqlite` driver through `database/sql`. The database is
opened once per process and shared by HTTP handlers and the seed command.

## Schema Ownership

- `server/internal/store/schema.sql` is the single owner of app table DDL. It
  is embedded into the server binary and applied verbatim at startup with
  `CREATE TABLE IF NOT EXISTS`.
- The current shape contains seven app tables: `user_roles`,
  `verified_identities`, `site_config`, `message_crypto_identities`,
  `message_crypto_backups`, `message_crypto_group_wraps`, and
  `message_prepared_sends`. Deleting an E2EE conversation removes all
  `message_crypto_group_wraps` rows for that group synchronously after the
  message service accepts the soft delete; expired prepared sends are removed
  by the bounded parent maintenance loop. The message service owns its
  `gc_run_state` single-row current/last run table; there is no
  `gc_purged_groups` table or app-wrap purge signal.
- There is no migration, versioning, or compatibility layer. Breaking schema
  changes update the DDL and all consumers together; existing deployments
  reset the app data (or restore a current-shape backup) when the shape changes.

## Connection Recipe

`store.Open(databaseURL)` converts `DATABASE_URL` (`file:/path/to.db`) to a
filesystem path, creates the parent directory with mode `0770`, and opens the
database with:

- DSN `file:<path>?_txlock=immediate`
- `db.SetMaxOpenConns(1)`
- `umask 007` during file creation; DB/WAL/SHM files are kept group-readable
  only (`0660`)
- Pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`,
  `busy_timeout = 5000`
- Embedded `schema.sql` applied on open

Production uses `DATABASE_URL=file:/app/data/app/sqlite/prod.db`; local defaults
use `file:data/app/sqlite/dev.db` relative to the app working directory.

## Query Boundaries

- All database access lives in `server/internal/store/` (roles, site config,
  crypto records, prepared sends, auth-keyed wipe). Other packages receive a
  `*store.Store` and call typed methods rather than issuing ad-hoc SQL.
- Queries use parameter placeholders; never concatenate untrusted input.
- `Store.WipeAuthKeyedData()` is the explicit current-shape cleanup for the
  auth-keyed tables before an auth contract/data reset (`site_config` survives).
  It is used by tests/E2E helpers and documented reset procedures, not by
  migration logic.
- Fresh storage is initialized by the service itself at startup; `bootstrap.sh`
  only creates empty, correctly-owned host directories.

## Backup and Reset

Backups and restores are host lifecycle operations owned by
[`web-deploy-env/docs/backup-restore.md`](../../web-deploy-env/docs/backup-restore.md).
For a breaking app schema change, stop the stack, wipe the app data directory
or restore a same-shape backup, and redeploy; do not add runtime migration
code.
