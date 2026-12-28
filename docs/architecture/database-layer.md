# Database Layer

- **Date:** 2026-06-29 (updated 2026-12-23)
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
    // Keep app-owned SQLite files no-world-bit (README runtime permission
    // policy); bootstrap/restore repair pre-existing host paths only.
    process.umask(0o007);
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");

    db.exec(DDL);
  }
  return db;
}
```

The DDL uses `CREATE TABLE IF NOT EXISTS` for every table, so opening an
existing database never rewrites its data.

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

Other `site_config` keys are app-owned message policy and server-only
operation records: `message_labels` (label catalog; defaults apply when
absent; unknown stored fields are rejected and malformed stored catalogs
fall back to defaults with a warning, never rewritten until an admin saves;
group entries drop the former `kind` field, so old catalogs containing it are
malformed; the stored JSON is internal and edited only through the structured
non-JSON `/admin/messages` row form),
`message_group_max_non_admin_members`, `message_broadcasts` (bounded
owner/status/revision CAS records; plaintext composer subject/body plus
`authCursor`, `audienceId`, counts, and terminal status; 50-record/16 MiB
budget), and `speech_interrupt_profile`.

### Message crypto and prepared-send tables (app-owned)

E2EE self-custody metadata and the idempotent send cache live in the app
database; no private key, group key, recovery code, or plaintext E2EE content
is stored:

```sql
CREATE TABLE IF NOT EXISTS message_crypto_identities (
  auth_sub            TEXT PRIMARY KEY,
  public_identity_json TEXT NOT NULL, -- <=1,024 bytes, valid JSON
  fingerprint         TEXT NOT NULL,  -- 64 lowercase hex
  suite               TEXT NOT NULL,  -- bcs1-x25519-ed25519-aes256gcm-hkdf-sha256
  created_at          INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS message_crypto_backups (
  auth_sub             TEXT PRIMARY KEY,
  identity_fingerprint TEXT NOT NULL, -- 64 hex
  suite                TEXT NOT NULL,
  kdf                  TEXT NOT NULL, -- PBKDF2-SHA-256
  kdf_iterations       INTEGER NOT NULL, -- 600,000–10,000,000
  salt                 TEXT NOT NULL, -- base64url, 16–32 decoded bytes
  nonce                TEXT NOT NULL, -- base64url, 12 decoded bytes (16 chars)
  ciphertext           TEXT NOT NULL, -- base64url, <=4,096 decoded / <=5,464 chars
  version              INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS message_crypto_group_wraps (
  group_id              TEXT NOT NULL,
  recipient_auth_sub    TEXT NOT NULL,
  suite                 TEXT NOT NULL,
  recipient_fingerprint TEXT NOT NULL,
  ephemeral_public_key  TEXT NOT NULL, -- base64url, 32 bytes (43 chars)
  nonce                 TEXT NOT NULL, -- base64url, 12 bytes (16 chars)
  wrapped_key           TEXT NOT NULL, -- base64url, 48 bytes (64 chars)
  created_by_auth_sub   TEXT NOT NULL,
  created_at            INTEGER NOT NULL,
  PRIMARY KEY (group_id, recipient_auth_sub)
) STRICT;

CREATE TABLE IF NOT EXISTS message_prepared_sends (
  auth_sub            TEXT NOT NULL,
  route               TEXT NOT NULL, -- 1–128 visible chars
  idempotency_key     TEXT NOT NULL, -- 1–128 visible chars
  request_hash        TEXT NOT NULL, -- 64 hex
  content_protection  TEXT NOT NULL, -- e2ee | managed | plaintext
  content_envelope    TEXT NOT NULL, -- base64url, <=174,763 chars
  notification_path   TEXT,          -- SQL NULL or <=2,048 relative path
  created_at          INTEGER NOT NULL,
  expires_at          INTEGER NOT NULL,
  PRIMARY KEY (auth_sub, route, idempotency_key)
) STRICT;
```

Helpers in `src/lib/message-crypto-store.ts` enforce create-only identity
inserts, explicit reset CAS on fingerprint + backup version (P21: deletes only
wraps where the caller is the recipient, keeps caller-created wraps for
others, and blocks repair into pre-reset groups), backup CAS, write-once
group wraps with active-member reads/repair, soft-delete wrap retention (wraps
are cleared by identity reset or auth data wipe, with no per-group hard-purge
hook), and atomic prepared-send reserve/reuse/conflict/expiry with 31-day TTL
plus 60-day post-expiry grace. The parent admin GC action calls
`purgeExpiredPreparedSends()` after service GC succeeds to delete rows past
that grace window. Auth data wipe deletes every `auth_sub`-keyed row in
`user_roles`, `verified_identities`, `message_crypto_identities`,
`message_crypto_backups`, `message_crypto_group_wraps`, and
`message_prepared_sends`, preserving only non-auth-keyed `site_config`;
identities/backups cannot survive an auth reset.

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

Tables are auto-created on first database connection by `getDb()` in `src/lib/db.ts`. Initialization is seeded by `dist/scripts/seed.js` (compiled from `scripts/seed.ts`, which reuses `src/lib/initial-admin.ts`, `src/lib/media-contract.ts`, `src/lib/speech-contract.ts`, `src/lib/message-contract.ts`, and `src/lib/speech-active-profile.ts`): `deploy.sh` runs it after the present backend services are healthy and before the new app release starts, it registers the first-party client and the present services' capability contracts (`message_box`, `message_send`, `message_notifications`, owned-only `message_group_manage`, and `message_moderation` with `status`/`acknowledge` actions), creates the env-configured admin and its app role when auth is empty, enforces that named account on later runs, and inserts the optional active interrupt profile when `site_config.speech_interrupt_profile` is absent. A failed seed stops the new release; a previously running release keeps serving. The long-running app does not receive the admin password; `npm run dev` keeps a dev-only startup fallback. Additional accounts are created from `/admin/users` or the auth management API. This is initialization, not migration; see `agent-dev-env/rules/seeding-standards.md`. The app-only `MESSAGE_CONTENT_KEY` in `.env` encrypts/decrypts managed envelopes and validates plaintext envelopes without putting content plaintext into SQLite for managed/E2EE modes; an auth contract/data reset requires deleting every `auth_sub`-keyed app row (or resetting the DB) and creating fresh test users.

## Data Directory

The `data/` directory contains:

| Path | Purpose | Git |
|---|---|---|
| `data/app/sqlite/dev.db` | App database (roles, verified identities, site config, E2EE identity/backup/wrap metadata, prepared-send cache) | Ignored |
| `data/app/sqlite/dev.db-wal` | WAL file | Ignored |
| `data/app/sqlite/dev.db-shm` | Shared memory file | Ignored |
| `data/media/` | Media service storage (files + `db/media.db`) | Ignored |
| `data/auth/` | Auth service storage (`db/auth.db` and signing keys) | Ignored |
| `data/speech/` | Speech service config storage (`db/speech.db`: settings, phrase profiles, and single-row schema initialization metadata; no audio, transcripts, or TTS output) | Ignored |
| `data/message/` | Message service storage (`db/message.db`: opaque-envelope messages, deliveries, groups including direct with required bounded display names, flat threads with retained `root_message_id`, recipient `email_preferences`, email addresses/jobs with purpose `notification`, block-word list, manual warnings, messaging bans, moderation audit events, settings, and idempotency tombstones) | Ignored |

Backup archives are written to `backups/` at the project root (`BACKUP_DIR`, default `./backups`), outside the data root, and are gitignored.

In production (Docker), each service mounts only its own directory: the app data root at `/app/data/app` (`${HOST_APP_DATA_DIR}:/app/data/app`), media at `/app/data/media` (`${HOST_MEDIA_DATA_DIR}:/app/data/media`), auth at `/app/data/auth` (`${HOST_AUTH_DATA_DIR}:/app/data/auth`), speech at `/app/data/speech` (`${HOST_SPEECH_DATA_DIR}:/app/data/speech`), and message at `/app/data/message` (`${HOST_MESSAGE_DATA_DIR}:/app/data/message`). Host paths and their defaults are documented in `web-deploy-env/templates/.env.example`.

The opt-in remote-dev stack is separate: its auth and speech config databases live under `agent-dev-env/data/auth` and `agent-dev-env/data/speech`, deconflicted from this project's `./data` and gitignored by the submodule. See the [remote-dev README](../../agent-dev-env/remote-dev/README.md) for its storage and trust model.
