# Database Layer

- **Date:** 2026-06-29 (updated 2026-12-16)
- **Scope:** SQLite schema, connection management, and query patterns

## Technology

**better-sqlite3** — A synchronous SQLite3 driver for Node.js. Synchronous operations simplify the codebase by eliminating callback or promise chains for database access. This is acceptable for a single-server application with low concurrency.

## Connection Management

The database connection is a **singleton** managed by `src/lib/db.ts`:

```typescript
import fs from "fs";
import path from "path";
import { DDL } from "./schema";

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");

    // DDL is idempotent (CREATE TABLE/INDEX IF NOT EXISTS), so opening an
    // existing database never rewrites its data.
    db.exec(DDL);
  }
  return db;
}
```

- **Lazy initialization** — The connection is created on first access, not at module load time
- **WAL mode** — Write-Ahead Logging allows concurrent reads during writes
- **Foreign keys** — Enforced at the database level
- **Busy timeout** — Waits for locks instead of failing immediately

## Database Path

The database location is determined by the `DATABASE_URL` environment variable:

```
DATABASE_URL=file:/app/data/app/sqlite/prod.db    # Production (Docker)
DATABASE_URL=file:./data/app/sqlite/dev.db         # Development (optional)
Falls back to:          data/app/sqlite/dev.db     # Default
```

The path is derived by stripping the `file:` prefix from `DATABASE_URL`. This supports both absolute paths (Docker volumes) and relative paths (local development).

## Schema

### `user_roles` Table

Accounts, passwords, and sessions live in the auth service (`web-deploy-env/auth-server/`). This app stores only its own role assignments, keyed by the auth identity `sub`:

```sql
CREATE TABLE IF NOT EXISTS user_roles (
  auth_sub   TEXT PRIMARY KEY,
  role       TEXT NOT NULL DEFAULT 'guest' CHECK(role IN ('admin', 'guest')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;
```

| Column | Type | Constraints |
|---|---|---|
| `auth_sub` | TEXT | Primary key (the auth service identity `sub`) |
| `role` | TEXT | Not null, default 'guest', constrained to 'admin' or 'guest' |
| `created_at` | TEXT | Not null, default current datetime |

A missing row means the default `guest` role; `admin` is the only privileged role. See [Authentication](../features/authentication.md) for the app's identity/roles boundary.

### `verified_identities` Table

App-owned record that an auth identity proved control of a one-time token (the `/verify` demo):

```sql
CREATE TABLE IF NOT EXISTS verified_identities (
  auth_sub    TEXT PRIMARY KEY,
  verified_at TEXT NOT NULL DEFAULT (datetime('now'))
) STRICT;
```

| Column | Type | Constraints |
|---|---|---|
| `auth_sub` | TEXT | Primary key (the auth service identity `sub`) |
| `verified_at` | TEXT | Not null, default current datetime |

Written by `markIdentityVerified()` (an upsert, because the token confirm is at-most-once) and read by `getVerifiedIdentities(authSubs)` for the admin badge, scoped to the identities visible on the page. Removing an account also deletes its row.

### `site_config` Table

```sql
CREATE TABLE IF NOT EXISTS site_config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
```

Key/value storage for editable site settings (site name and other small app-level values). Media backgrounds are **not** stored here; they are media-side references. `src/lib/site-config.ts` is the single mapping point for this table.

Speech stores one app-owned key here: `speech_interrupt_profile` in
`src/lib/speech-active-profile.ts`. It applies to interrupt only; there is no
app-owned phrases profile key because phrases profiles are request-scoped
through the capability BFF.

| Stored value | Meaning |
|---|---|
| Row absent | No active interrupt profile is selected; interrupt is omitted. |
| Empty string | Explicit **None** from the admin; interrupt is omitted and a later seed cannot re-enable it. |
| Valid profile ID | The active interrupt profile; the capability BFF verifies it per request. |
| Invalid value | Corrupt/manual edit; interrupt is omitted and the admin page warns. |

The seed inserts this key only when it is absent (`INSERT OR IGNORE` via
`insertSiteConfigIfAbsent`); the admin Server Action is the only upsert path. A
DB read failure at the BFF or demo page soft-omits interrupt and leaves
STT/TTS and requested phrase detection available.

## TypeScript Interfaces

Defined in `src/lib/db.ts`:

```typescript
export type AppRole = "admin" | "guest";
```

Rows are mapped to domain objects in one place (`getUserRole()` maps a `user_roles` row to `AppRole`, defaulting to `guest`), and callers use the repository functions (`getUserRole`, `getUserRoles`, `getAdminRoles`, `setUserRole`, `deleteUserRole`, `getVerifiedIdentities`) instead of writing their own queries. `getUserRoles` and `getVerifiedIdentities` take the visible `authSubs` set; `getAdminRoles` feeds the last-admin guard. The `AppRole` union mirrors the SQL `CHECK` constraint.

## Access Rules

| Context | Access |
|---|---|
| Server Components | ✅ Read and write |
| Route Handlers | ✅ Read and write |
| Server Actions | ✅ Read and write |
| Client Components | ❌ Never |

Database access is **server-only**. Client Components must go through Server Actions or Route Handlers to read or write data.

## Query Patterns

### Parameterized queries only

```typescript
// ✅ Safe — parameterized
const row = db.prepare("SELECT role FROM user_roles WHERE auth_sub = ?").get(sub);

// ❌ Never — string concatenation
const row = db.prepare(`SELECT role FROM user_roles WHERE auth_sub = '${sub}'`).get();
```

### Typed results

```typescript
const row = db.prepare("SELECT role FROM user_roles WHERE auth_sub = ?").get(sub) as
  | { role: AppRole }
  | undefined;
const roles = db.prepare("SELECT auth_sub, role FROM user_roles").all() as {
  auth_sub: string;
  role: AppRole;
}[];
const count = db.prepare("SELECT COUNT(*) as count FROM user_roles WHERE role = 'admin'").get() as {
  count: number;
};
```

## Seeding

Tables are auto-created on first database connection by `getDb()` in `src/lib/db.ts`. Initialization is seeded by `dist/scripts/seed.js` (compiled from `scripts/seed.ts`, which reuses `src/lib/initial-admin.ts`, `src/lib/media-contract.ts`, `src/lib/speech-contract.ts`, `src/lib/message-contract.ts`, and `src/lib/speech-active-profile.ts`): `deploy.sh` runs it after auth, media, speech, and message health and before the new app release starts, it registers the first-party client and media/speech/message capability contracts, creates the env-configured admin and its app role when auth is empty, enforces that named account on later runs, and inserts the optional active interrupt profile when `site_config.speech_interrupt_profile` is absent. A failed seed stops the new release; a previously running release keeps serving. The long-running app does not receive the admin password; `npm run dev` keeps a dev-only startup fallback. Additional accounts are created from `/admin/users` or the auth management API. This is initialization, not migration; see `agent-dev-env/rules/seeding-standards.md`.

## Data Directory

The `data/` directory contains:

| Path | Purpose | Git |
|---|---|---|
| `data/app/sqlite/dev.db` | App database (roles, verified identities, site config) | Ignored |
| `data/app/sqlite/dev.db-wal` | WAL file | Ignored |
| `data/app/sqlite/dev.db-shm` | Shared memory file | Ignored |
| `data/media/` | Media service storage (files + `db/media.db`) | Ignored |
| `data/auth/` | Auth service storage (`db/auth.db` and signing keys) | Ignored |
| `data/speech/` | Speech service config storage (`db/speech.db`: settings and phrase profiles only; no audio, transcripts, or TTS output) | Ignored |
| `data/message/` | Message service storage (`db/message.db`: messages, deliveries, forwarding addresses, email jobs, settings, and idempotency tombstones) | Ignored |

Backup archives are written to `backups/` at the project root (`BACKUP_DIR`, default `./backups`), outside the data root, and are gitignored.

In production (Docker), each service mounts only its own directory: the app data root at `/app/data/app` (`${HOST_APP_DATA_DIR}:/app/data/app`), media at `/app/data/media` (`${HOST_MEDIA_DATA_DIR}:/app/data/media`), auth at `/app/data/auth` (`${HOST_AUTH_DATA_DIR}:/app/data/auth`), speech at `/app/data/speech` (`${HOST_SPEECH_DATA_DIR}:/app/data/speech`), and message at `/app/data/message` (`${HOST_MESSAGE_DATA_DIR}:/app/data/message`). Host paths and their defaults are documented in `web-deploy-env/templates/.env.example`.

The opt-in remote-dev stack is separate: its auth and speech config databases live under `agent-dev-env/data/auth` and `agent-dev-env/data/speech`, deconflicted from this project's `./data` and gitignored by the submodule. See the [remote-dev README](../../agent-dev-env/remote-dev/README.md) for its storage and trust model.
