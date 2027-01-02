# Database Layer

- **Date:** 2026-12-31
- **Scope:** App-owned PostgreSQL schema, connection management, and query patterns

## Technology

The app server owns one logical PostgreSQL database (`app`, owned by role
`app_app`) through `server/internal/store/` using the `pgx/v5` standard-library
driver (`pgx/v5/stdlib`) and `database/sql`. Each shared service owns its own
logical database (`auth`, `media`, `message`, `speech`) in the same PostgreSQL
cluster; `web-deploy-env/docker/initdb` is the sole DB/role provisioning owner
and creates empty roles/databases only. No service owns a database file, and
there is no SQLite fallback or dual-engine abstraction.

## Schema Ownership

- `server/internal/store/schema.sql` is the single owner of app table DDL. It
  is embedded into the server binary and applied current-shape at startup
  under a PostgreSQL advisory lock with `CREATE TABLE IF NOT EXISTS`.
- The current shape contains the auth-sub-keyed and app-owned tables
  `user_roles`, `verified_identities`, `site_config`,
  `message_crypto_identities`, `message_crypto_backups`,
  `message_crypto_group_wraps`, and `message_prepared_sends`, plus the compact
  coordination tables for maintenance runs and the fenced admin-transition
  lease. Other services own their own schemas; the message service owns its
  `gc_run_state` and durable lease/job tables.
- There is no migration, versioning, or compatibility layer. Breaking schema
  changes update the DDL and all consumers together; an existing deployment
  resets the affected current-shape logical database through the guarded
  `deploy.sh --reset-schemas <list>` / `k3s/deploy.sh --reset-schemas <list>`
  lifecycle (stopped workloads and explicit confirmation) or restores a
  current-shape backup.

## Connection Recipe

`store.Open(ctx, Options{DSN})` requires a PostgreSQL DSN (`postgres://` or
`postgresql://`; `file:`/SQLite DSNs are rejected). Configuration owns
`DATABASE_URL` plus optional pool bounds (`DATABASE_MAX_OPEN_CONNS`,
`DATABASE_MAX_IDLE_CONNS`, `DATABASE_LOCK_MAX_CONNS`,
`DATABASE_CONN_MAX_LIFETIME`, `DATABASE_CONN_MAX_IDLE_TIME`,
`DATABASE_HEALTH_CHECK_PERIOD`); defaults are documented in each consuming
service's `web-deploy-env/deploy/compose/.env.<service>.example` template and
read from that service's `.env.<service>` file (Compose does not forward these
pool/timing keys from `.env`; K3s charts inject values/chart defaults). The
store:

- opens one shared `database/sql` pool;
- keeps a small separate bounded reserve of dedicated `pgx` connections for
  session advisory locks (maintenance class reserved so maintenance cannot be
  starved by request-class locks);
- verifies connectivity and applies the embedded current-shape schema at
  startup under an advisory lock;
- uses PostgreSQL time (`now()`/`clock_timestamp()`) as the authority for
  leases, expiry, rate/upload windows, and maintenance cutoffs rather than
  trusting replica wall clocks;
- propagates `context.Context` through every query and transaction with
  bounded timeouts.

## Query Boundaries

- All database access lives in `server/internal/store/` (roles, verified
  identities, site config, crypto records, prepared sends, upload-capability
  limiter, maintenance runs, admin-transition lease, auth-keyed wipe). Other
  packages receive a `*store.Store` and call typed methods rather than issuing
  ad-hoc SQL.
- Queries use PostgreSQL parameter placeholders (`$1`, ...); never concatenate
  untrusted input. Row locks/fencing use `FOR UPDATE`/CAS predicates in the
  same transaction as the state change they protect.
- Prepared-send reservation is atomic and single-insert under concurrency; the
  shared upload-capability limiter is a saturating no-write rejection counter;
  maintenance runs and admin role/ban transitions use durable fencing tokens
  and correlated cleanup so stale replicas cannot commit stale state.
- `Store.WipeAuthKeyedData()` is the explicit current-shape cleanup for the
  auth-keyed tables before an auth contract/data reset (`site_config` survives).
  It is used by tests/E2E helpers and documented reset procedures, not by
  migration logic.
- Fresh storage is initialized by the service itself at startup; host
  lifecycle tooling only provisions empty roles/databases and correctly-owned
  host directories.

## Backup and Reset

Backups and restores are host lifecycle operations owned by
[`web-deploy-env/docs/backup-restore.md`](../../web-deploy-env/docs/backup-restore.md).
Compose uses online data-only per-database `pg_dump` archives for active DB
services with media hold/reconcile (when media is selected) and the always-captured
auth-key archive; the opt-in K3s path uses the same data-only contract with
PGO + pgBackRest WAL/PITR and off-cluster encrypted copies. Backup policy comes
from shared project `.env` `BACKUP_*` for both modes; the shared OCI registry is
not backed up or restored. For a breaking app schema change, stop the stack
and reset the app logical database through the lifecycle reset owner (or
restore a same-shape backup), then redeploy; do not add runtime migration code.
