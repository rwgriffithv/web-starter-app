# Auth Initialization

- **Date:** 2026-12-19
- **Scope:** First-account and resource-contract initialization for this demo
  web app, including missing-database bootstrap and host-persistent storage.

## Context

The demo app initializes accounts with a one-shot `seed` job with fail-closed
ordering, after the present backend services are healthy and before the new app
release serves. The long-running web process never loads `.env.seed` or
receives `ADMIN_PASSWORD`; a seed failure stops the new release.

The auth service owns identities and credentials; the app owns its roles. The
`agent-dev-env/remote-dev` stack owns its own initialization and storage
documentation; see
[`agent-dev-env/remote-dev/README.md`](../../agent-dev-env/remote-dev/README.md).

## Design Decisions

### Four-stage procedure

1. **Provision (host tooling):** create env files and empty, correctly-owned
   data directories. Never create or write a database file.
2. **Self-initialize (auth service):** create the current schema, seed missing
   settings rows from `.env.auth`, and serve health. An empty directory is
   valid.
3. **Initialize the account and resource contracts (one-shot seed job):** after
   the present backend services are healthy and before the new app release
   serves, create the app's first-party client if it is absent, reconcile only
   the env-configured account through the auth management API, then register
   the present services' capability contracts and add this app
   as a minter.
   The seed also seeds its optional active interrupt profile selection from
   `.env.seed` when the app database has no selection yet, and writes its
   app-owned `admin` role. An existing client or active interrupt-profile
   selection is operator-owned and left untouched. The job never opens the
   auth SQLite file.
4. **Serve:** start the long-running app without the seed password in its
   process environment.

### One-shot init job, same image

The app uses a one-shot job from the app release, run with
`docker compose --profile seed run --rm`. `deploy.sh` starts the present
backend services, waits for their health, runs the seed when the seed service
is present, and only then starts (or restarts) the app. A failed seed stops the new release; a previously running
release keeps serving. No stopped seed container remains for the health wait.
Compose health is the primary gate; the seed also re-checks `/healthz` with a
bounded retry before account work. The job is compiled from `scripts/seed.ts`
to `dist/scripts/seed.js` and reuses `src/lib/initial-admin.ts`,
`src/lib/media-contract.ts`, `src/lib/speech-contract.ts`, and
`src/lib/message-contract.ts`; there is no second auth-call, role, or contract
implementation.

The seed stages are independent on purpose:

1. Register the first-party client (also when `ADMIN_PASSWORD` is empty).
2. Reconcile the configured account; a missing password skips only this stage.
3. Fetch the media contract, fail closed on media-owned drift, create absent
   purposes, and union in this app plus any configured session/service minters.
4. Fetch the speech contract, fail closed on speech-owned drift, create absent
   purposes (including `speech_phrases` on the release image), and union in this
   app. No phrases profile is seeded or selected; the existing
   `speech_interrupt_profile` key remains interrupt-only.
5. When speech is configured, seed `site_config.speech_interrupt_profile` from
   `SPEECH_INTERRUPT_PROFILE` only if the key is absent. Verify the named profile
   first; invalid, missing, or disabled values fail the seed and write nothing.
   An existing selection is never read from the env or rewritten.
6. When `MESSAGE_SERVICE_URL` is configured (Compose sets it for production),
   fetch the message contract, require `message_box`,
   `message_send`, `message_notifications`, `message_group_manage`, and
   `message_moderation`, fail closed on message-owned drift, create absent
   purposes, and union in this app. An unset URL skips message registration
   cleanly. A fresh auth database seeds all five purposes at contract revision
   3.

Any stage failure fails the production seed. The development startup fallback
keeps account seeding independent and registers the media and message contracts
in separate guarded blocks: a media or message outage or contract-drift warning
does not block the dev server or the other contract, but affected private
capability reads fail closed until registration succeeds.

### Credential separation

The demo app service loads only `.env.app` for normal runtime values. The
one-shot seed service loads `.env.app` plus `.env.seed`; `.env.seed` is the only
file containing `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_NAME`, so the
long-running app never receives them. `AUTH_CLIENT_ID` and its optional
`AUTH_CLIENT_AUDIENCES` live in `.env.app` because both the app (login) and the
seed (client registration) need the same client identity. `MESSAGE_CONTENT_KEY`
(64 lowercase hex characters) lives only in `.env`; Compose forwards it only to
the app container, never to the seed, message, or other services, and the
message server never holds it. There is no entrypoint
filter and no credential marker. `AUTH_API_TOKEN` remains in the app because its
admin UI uses the management API; that is an app capability, not a seed
credential. The seed job also receives `MEDIA_SERVICE_URL`/`MEDIA_API_TOKEN` and
`MESSAGE_SERVICE_URL`/`MESSAGE_API_TOKEN` so it can read their contracts through
the management APIs; those service tokens stay server-side. Optional
`MEDIA_CAPABILITY_SESSION_MINTERS` and `MEDIA_CAPABILITY_SERVICE_MINTERS`
entries are additional clients to authorize, never a replacement for the app's
own minter. If a media purpose requires introspection, the seed also needs to
see that the verifier secret is configured and fails before changing auth when
it is absent. Message SMTP credentials live only in `.env.message`, loaded by
the message service container. Logs contain identifiers and outcomes, never
passwords or tokens.

`npm run dev` loads `.env` + `.env.app` + `.env.seed` for the dev-only startup
fallback in `src/instrumentation.ts` (with the dev-only password fallback in
`scripts/dev.mjs`). The production app service never loads `.env.seed`; the
seed job fails closed.

### Account policy

- Create this app's first-party client if it is absent, before any login can
  succeed. `PUT /admin/clients/{AUTH_CLIENT_ID}` carries the client name, kind
  `first_party`, enabled state, allowed audiences, and scopes. Login rejects an
  unknown or disabled client. Never rewrite an existing client: re-enabling it,
  changing audiences, or replacing scopes would undo operator decisions on the
  next deploy. Log a warning when the seed's expected values differ.
- Create the configured account when auth has no accounts.
- Enforce the configured account's password and app role on later seed runs.
- For an inactive account, enforce the password (the auth reset revokes sessions
  when the password actually changes) and only then reactivate it: a rejected
  password must not leave the account active with its old credential.
- Enforce the password before granting the app role, so a rejected password
  policy cannot leave a new admin behind.
- Fail on an active ban or a soft-deleted username; never unban or restore
  implicitly. A ban revokes sessions, so reactivation never revives old
  credentials.
- Leave other accounts untouched. This app is multi-user: a missing configured
  username with other accounts present is skipped, not renamed.
- Empty `ADMIN_PASSWORD` skips only account reconciliation; the client and
  media/speech/message contract/minters are still registered.
- A missing `ADMIN_USERNAME` outside development is a configuration error and
  fails the seed closed, even when `ADMIN_PASSWORD` is also empty.

### Media capability contract

- Media owns the contract. The seed fetches
  `GET /media/api/v1/capability-contract` with `MEDIA_API_TOKEN`, validates the
  version and shape, and registers each purpose through auth's management API.
- Media-owned fields must match exactly: audience, enabled state, claim schema
  (structural comparison), TTL bounds, mint rate, revocability, and
  introspection mode. Drift fails with the purpose, field, expected value, and
  actual value; the seed never rewrites the operator's purpose.
- Minters are a union. Extra session/service minters are expected in a shared
  deployment and are preserved. The app's own client is added automatically;
  the env lists add other clients.
- Purpose registration is a separate stage from first-admin reconciliation, so
  a missing admin password or an account problem cannot silently disable media
  authorization.
- No migration: purposes are created through the management API on the fresh
  auth database. Changing the contract is a deploy, not a runtime setting.

### Message capability contract

- Message owns the contract at `GET /message/api/v1/capability-contract`.
  When `MESSAGE_SERVICE_URL` is configured, the seed fetches
  it with `MESSAGE_API_TOKEN`, requires contract revision 3 and the five
  purposes `message_box`, `message_send`, `message_notifications`,
  `message_group_manage`, and `message_moderation`, validates the
  version/shape/audience, and registers each absent purpose through auth's
  management API. `message_box` accepts `box` `inbox|outbox|both|none` with
  optional `group_scope` `member|all`; `message_send` accepts
  `max_recipients` 1–1,000,000; `message_notifications` stays exact
  (`action: "manage"`); `message_group_manage` requires `scope` `owned` only
  and `max_members` 1–1,000,000; `message_moderation` accepts only
  `action: "status"` or `"acknowledge"`. There is no alias or compatibility
  path.
- Message-owned fields use the same fail-closed drift comparison as media and
  speech; drift reports the purpose, field, expected value, and actual value
  without rewriting the operator's purpose. Existing extra minters are
  preserved and this app's first-party client is added as a session minter.
- An unset `MESSAGE_SERVICE_URL` skips message registration cleanly; local
  `npm run dev` points the app and message service at loopback, and Compose
  supplies the URL and token to the production seed.

### Destructive auth data/contract reset and E2EE cleanup

Breaking message and auth contract changes require a one-time
**destructive auth data reset**: stop services, wipe
`HOST_AUTH_DATA_DIR` (users, sessions, signing keys, and contract registry),
and wipe `HOST_MESSAGE_DATA_DIR`. There is no migration, backup/restore, or
compatibility path for these binaries. Before re-seeding, delete every `auth_sub`-keyed app row —
`user_roles`, `verified_identities`, `message_crypto_identities`,
`message_crypto_backups`, `message_crypto_group_wraps`, and
`message_prepared_sends` — or reset the app database; preserve only
non-auth-sub-keyed settings such as `site_config`. The server-only
`wipeAuthKeyedAppData()` helper in `src/lib/db.ts` performs exactly that
six-table delete in one transaction (leaving `site_config` intact) for scripted
resets; E2E invokes it from the compiled app build. E2EE identities, backups,
and wraps cannot survive an auth wipe because `auth_sub` values change, and
old E2EE content cannot be decrypted without the old identities/wraps.

Then run the coordinated build/deploy/seed, reinitialize the first account and
roles, and create explicit non-admin test users A/B through the normal admin
account flow. Each user establishes their own E2EE identity and recovery
backup in their own browser. Record the new `auth_sub` values; do not assume
the seed creates A/B or that old app rows match the new identities. If the
preserved label catalog is malformed (including an old shape whose group
entries still contain the removed `kind` field), reads/validations fall back
to the built-in defaults with a warning and never rewrite the stored value
until an admin explicitly re-saves it.

Deleted auth accounts leave group membership rows inert (P20): there is no
cross-service deletion hook, self-promotion, or admin membership override.
Owner loss can leave a group read-only; recovery is operator-only destructive
reset or manual SQL. Explicit E2EE identity reset (P21) is a CAS operation on
the app identity; it deletes only wraps where the caller is the recipient,
keeps wraps the caller created for others, blocks repairing wraps into groups
that predate the caller's current identity, and does not revoke old keys —
old content becomes unreadable to the reset caller and a new group is required.
See [`web-deploy-env/docs/auth-server.md`](../../web-deploy-env/docs/auth-server.md)
and [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md)
for the service-owned reset and lifecycle details.

### Storage

The app's service data lives under `./data/` (`data/app`, `data/media`,
`data/auth`, config-only `data/speech`, and `data/message`), owned by the app
project and backed up by `backup.sh`.

### No migration

**No migration. Old databases and configs are wiped.** The current schema is
created fresh; there is no upgrade path, compatibility shim, old-data detection,
or import. Migration remains temporary operator tooling outside the application
lifecycle (`agent-dev-env/rules/migration-standards.md`).

### Rule ownership

`agent-dev-env/rules/seeding-standards.md` owns the general initialization and
seeding standard: provisioning, idempotency, named-account enforcement,
one-shot execution, credentials, failures, no migration, storage, testing, and
documentation. `agent-dev-env/rules/database-standards.md` §8 stays limited to
schema/settings self-initialization and links to it. Auth-server-specific usage
guidance — management API, token model, admin bootstrap, recommended
integration — remains in `web-deploy-env/docs/auth-server.md` as the single
source of truth; this record links there instead of restating endpoints or
env defaults.

## Blueprint

| Path | Role |
|---|---|
| `scripts/seed.ts`, `tsconfig.seed.json`, `package.json` | Compile and run the demo one-shot seed from the app image (`dist/scripts/seed.js`). |
| `src/lib/initial-admin.ts` | Shared reconciliation policy: first-party client creation when absent, create, ban/tombstone refusal, password → reactivate → role. |
| `src/lib/media-contract.ts` | Fetch/validate the media-owned contract, compare media-owned fields, register absent purposes, and union minters. |
| `src/lib/message-contract.ts` | Fetch/validate the message-owned contract, require its five purposes (`message_box`, `message_send`, `message_notifications`, `message_group_manage`, `message_moderation`) at revision 3, fail closed on message-owned drift, register absent purposes, and union the app minter; skip when `MESSAGE_SERVICE_URL` is unset. |
| `src/lib/speech-contract.ts` | Fetch/validate the speech-owned contract, reject speech-owned drift, register absent purposes (including `speech_phrases`), and union the app minter; also the server-only management client for the capability BFF, requested-profile verification, and `/admin/speech` reads/writes. |
| `src/lib/speech-active-profile.ts` | App-owned active **interrupt** profile in `site_config`, including the absent-only seed from `.env.seed` and the admin upsert. Phrase-detection profiles are request-scoped and have no app key. |
| `src/lib/auth-client.ts` | Typed management helpers (`findClient`, `upsertClient`, capability purpose read/upsert/minter-union, `findDeletedUserByUsername`, `setUserActive`, `resetUserPassword`). |
| `web-deploy-env/templates/Dockerfile.ts` | Runs `build:seed --if-present`; copies `dist/` into the production image. |
| `web-deploy-env/templates/docker-compose.yml` | One-shot `seed` service that loads `.env.app` + `.env.seed`; app service loads only `.env.app`; auth, media, speech, and message health gates. |
| `web-deploy-env/scripts/deploy.sh` | Auth, media, speech, and message healthy → seed → app; fails closed. |
| `agent-dev-env/rules/seeding-standards.md` | General rule; service docs own their concrete interfaces. |

## Compliance

- [x] Host tooling creates only directories and env; no database content.
- [x] Auth service owns schema and settings self-initialization.
- [x] Seed creates the first-party client when absent and uses the auth
  management API for auth data and the app's own data layer for its role; no
  direct auth SQL or password hashing.
- [x] Seed registers the media/message-owned contracts (the message contract
  has five purposes at revision 3) through auth's management API, fails closed
  on owned drift, and preserves extra minters.
- [x] Missing `ADMIN_PASSWORD` skips only account reconciliation; client and
  contract registration still run.
- [x] Seed is idempotent, env-driven, and touches only the configured client and
  account.
- [x] Bans and tombstones fail with instructions; inactive accounts enforce the
  password, then reactivate; password is enforced before role.
- [x] Seed runs after the present backend services are healthy and before the
  new app release; failure stops the new release and leaves any previous
  release running.
- [x] Long-running app loads only `.env.app`; the seed job also loads
  `.env.seed`.
- [x] Storage is project-local under `./data`.
- [x] No migration, old-data detection, or compatibility shim.
- [x] Dev startup fallback is development-only.
- [x] General rule and auth-server docs have one owner each; no duplicated
  endpoint or env lists.
