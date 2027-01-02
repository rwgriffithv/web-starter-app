# Auth Initialization

- **Date:** 2026-12-29
- **Scope:** First-account and resource-contract initialization for this demo
  web app, including fresh-database bootstrap and host-persistent storage.

## Context

The demo app initializes accounts with a one-shot `app-server seed` job with
fail-closed ordering, after all active backend services are healthy and before
the new app release serves. The long-running `app-server serve` process never
loads `.env.seed` or receives `ADMIN_PASSWORD`; a seed failure stops the new
release.

The auth service owns identities and credentials; the app owns its roles in
`user_roles`. The `agent-dev-env/remote-dev` stack owns its own initialization
and storage documentation; see
[`agent-dev-env/remote-dev/README.md`](../../agent-dev-env/remote-dev/README.md).

## Design Decisions

### Four-stage procedure

1. **Provision (host tooling):** create env files, empty correctly-owned host
   directories (PostgreSQL data, shared media `data/`+`tmp/`, mode-`0700`
   auth-key directory), generated DSNs/secrets, and the empty logical
   databases/roles through `web-deploy-env/docker/initdb`. Tooling creates no
   service tables or content.
2. **Self-initialize (services):** auth, media, message, speech, and the app
   create their current PostgreSQL schemas under an advisory lock, seed
   missing settings rows from their owned env file on first boot, and serve
   health. An empty current-shape database is valid. Auth loads provisioned
   read-only keys and never self-initializes keys at replica startup.
3. **Initialize the account and resource contracts (one-shot seed job):** after
   all active backend services are healthy and before the new app release
   serves, create the app's first-party client if it is absent, reconcile only
   the env-configured account through the auth management API, then register
   the active optional services' capability contracts and add this app as a
   minter.
   The seed also writes its app-owned `admin` role, ensures the default
   `interrupt` profile when needed, and seeds the active interrupt-profile
   selection when the app database has no selection yet. An existing client,
   existing speech profile, or active interrupt-profile selection is
   operator-owned and left untouched. The job never opens the auth database
   directly.
4. **Serve:** start the long-running app without the seed password in its
   process environment.

### One-shot init job, same image

The app uses the Compose `seed` service from the same app image, with
`entrypoint: ["/app/seed"]` (wrapping `app-server seed`). `deploy.sh` always
runs the standardized seed stage: it starts the active backend services, waits
for their health, runs the `seed` service, and only then starts or restarts the
app. Every Compose root includes `services/seed.yml`, `.env.seed` is always
created/used, and there is no seed-omission path (direct `docker compose run seed`
is unsupported; seed execution is deploy-managed only). A failed seed
stops the new release; a previously running release keeps serving. No stopped
seed container remains for the health wait.

The seed stages are independent on purpose:

1. Register the first-party client (also when `ADMIN_PASSWORD` is empty).
2. Reconcile the configured account; a missing password skips only this stage.
3. When `MEDIA_SERVICE_URL` is configured, fetch the media contract, fail closed
   on media-owned drift, create absent purposes, and union in this app plus any
   configured session/service minters. Empty/unset optional URL means media is
   absent/unconfigured and this stage skips and logs.
4. When `SPEECH_SERVICE_URL` is configured, fetch the speech contract, fail
   closed on speech-owned drift, create absent purposes (including
   `speech_phrases` on the release image), and union in this app. Profile work is
   interrupt-only; no phrases profile is seeded or selected, and the existing
   `speech_interrupt_profile` key remains interrupt-only. Empty/unset optional
   URL means speech is absent/unconfigured and this stage skips and logs.
5. When speech is configured and `site_config.speech_interrupt_profile` is
   absent, ensure the first-boot interrupt profile and selection:
   - An unset or empty `SPEECH_INTERRUPT_PROFILE` (or explicit `interrupt`)
     targets the default `interrupt` profile: label `Interrupt`, enabled,
     phrases `stop` and `cancel`. If that profile is missing, the seed creates
     it through the speech management API; if it already exists, its label,
     phrases, and enabled state are left untouched. A disabled default profile
     fails the seed.
   - An explicit different `SPEECH_INTERRUPT_PROFILE` must name a valid,
     already-existing, enabled profile. The seed verifies it and fails closed
     for an invalid, missing, or disabled value without creating or editing
     that profile.
   - The seed verifies the target profile is enabled before writing the
     absent-only selection. An existing selection, including an admin's
     explicit **None** (empty value), is never read from the env, overwritten,
     or followed by profile creation.
6. When `MESSAGE_SERVICE_URL` is configured (Compose sets it when message is
   selected), fetch the message contract, require `message_box`, `message_send`,
   `message_notifications`, `message_group_manage`, and `message_moderation`,
   fail closed on message-owned drift, create absent purposes, and union in
   this app. An empty/unset optional URL means message is absent/unconfigured;
   message registration skips and logs.

Any stage failure fails the production seed. Local development runs the same
binary with `app-server seed --best-effort` as a separate child of the shared
local stack runner (`scripts/local-stack.mjs`, invoked by `scripts/dev.mjs`)
with `.env.seed` plus dev defaults, logging independent
warnings for client/admin/media/speech/message stages and continuing on
failure. The long-running server never seeds. The one-shot seed is idempotent:
a second run leaves existing clients, contracts, speech profiles, and the
interrupt selection intact and enforces the configured account.

### Credential separation

The demo app service loads only `.env.app` for normal runtime values. The
Compose `seed` service loads `.env.app` plus `.env.seed`; `.env.seed` is the only
file containing `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_NAME`, so the
long-running app never receives them. `AUTH_CLIENT_ID` and its optional
`AUTH_CLIENT_AUDIENCES` live in `.env.app` because both the app (login) and the
seed (client registration) need the same client identity. `MESSAGE_CONTENT_KEY`
(64 lowercase hex characters) lives only in `.env`; Compose forwards it only to
the app container, never to the seed, message, or other services, and the
message server never holds it. There is no entrypoint filter and no credential
marker. `AUTH_API_TOKEN` remains in the app because its admin UI and session
mediation use the management API; that is an app capability, not a seed
credential. When their optional services are selected, the seed job receives
that service's URL/token (`MEDIA_SERVICE_URL`/`MEDIA_API_TOKEN`,
`SPEECH_SERVICE_URL`/`SPEECH_API_TOKEN`, `MESSAGE_SERVICE_URL`/`MESSAGE_API_TOKEN`)
so it can read contracts through the management APIs; those service tokens stay
server-side. Required `AUTH_SERVICE_URL` fails at consumer config when empty;
optional URLs empty/unset mean absent/unconfigured with no hardcoded cluster-host
defaults. Optional
`MEDIA_CAPABILITY_SESSION_MINTERS` and `MEDIA_CAPABILITY_SERVICE_MINTERS`
entries are additional clients to authorize, never a replacement for the app's
own minter. If a media purpose requires introspection, the seed also needs to
see that the verifier secret is configured and fails before changing auth when
it is absent. Message SMTP credentials live only in `.env.message`, loaded by
the message service container. Logs contain identifiers and outcomes, never
passwords or tokens.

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
  When `MESSAGE_SERVICE_URL` is configured, the seed fetches it with
  `MESSAGE_API_TOKEN`, requires contract revision 3 and the five purposes
  `message_box`, `message_send`, `message_notifications`,
  `message_group_manage`, and `message_moderation`, validates the
  version/shape/audience, and registers each absent purpose through auth's
  management API. `message_box` accepts `box` `inbox|outbox|both|none` with
  optional `group_scope` `member|all`; `message_send` accepts `max_recipients`
  1–1,000,000; `message_notifications` stays exact (`action: "manage"`);
  `message_group_manage` requires `scope` `owned` only and `max_members`
  1–1,000,000; `message_moderation` accepts only `action: "status"` or
  `"acknowledge"`. There is no alias or compatibility path.
- Message-owned fields use the same fail-closed drift comparison as media and
  speech; drift reports the purpose, field, expected value, and actual value
  without rewriting the operator's purpose. Existing extra minters are
  preserved and this app's first-party client is added as a session minter.
- An unset `MESSAGE_SERVICE_URL` skips message registration cleanly; local
  `npm run dev` points the app and message service at loopback, and Compose
  supplies the URL and token to the production seed.

### Destructive auth data/contract reset and E2EE cleanup

Breaking message and auth contract changes require a one-time **destructive
auth data reset**: stop services, reset the `auth` and `message` logical
databases (and the auth key directory via the guarded auth-key lifecycle), and
retire old auth signing keys. There is no migration, backup/restore, or
compatibility path for these binaries. Before re-seeding, delete every
`auth_sub`-keyed app row — `user_roles`, `verified_identities`,
`message_crypto_identities`, `message_crypto_backups`,
`message_crypto_group_wraps`, and `message_prepared_sends` — or reset the app
logical database; preserve only non-auth-sub-keyed settings such as
`site_config`. The server store method `Store.WipeAuthKeyedData()` performs
exactly that six-table delete in one transaction (leaving `site_config`
intact) for scripted resets; E2E invokes the equivalent against its isolated
per-run app database. E2EE identities,
backups, and wraps cannot survive an auth wipe because `auth_sub` values
change, and old E2EE content cannot be decrypted without the old
identities/wraps.

Then run the coordinated build/deploy/seed, reinitialize the first account and
roles, and create explicit non-admin test users A/B through the normal admin
account flow. Each user establishes their own E2EE identity and recovery
backup in their own browser. Record the new `auth_sub` values; do not assume
the seed creates A/B. If the stored label catalog is malformed or contains
unknown fields, reads/validations fall back to the built-in defaults with a
warning and never rewrite the stored value until an admin explicitly re-saves
it.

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

All five services persist structured state in PostgreSQL logical databases
(`app`, `auth`, `media`, `message`, `speech`) owned by the shared
`web-deploy-env` Compose/K3s deployment. Host state is PostgreSQL data
(`HOST_POSTGRES_DATA_DIR`, default `./data/postgres`), the shared media root
(`HOST_MEDIA_DATA_DIR`, default `./data/media`, with durable `data/` and
backup-excluded scratch `tmp/`), and provisioned auth keys
(`HOST_AUTH_KEY_DIR`, default `./data/auth-keys`, mode `0700`). Host backups
are owned by the toolkit backup lifecycle.

### No migration

**No migration. Old databases and configs are wiped.** The current schema is
created fresh; there is no upgrade path, compatibility shim, old-data detection,
or import. Migration remains temporary operator tooling outside the application
lifecycle (`agent-dev-env/rules/migration.md`).

## Blueprint

| Path                                               | Role                                                                                                       |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `server/cmd/app-server/main.go`                    | Exposes `serve`, `seed [--best-effort]`, and `healthcheck`.                                                |
| `server/internal/seed/`                            | One-shot account/client/contract/active-profile initialization.                                            |
| `server/internal/clients/`                         | Server-only auth/media/speech/message management clients.                                                  |
| `server/internal/store/`                           | App PostgreSQL roles/site config/crypto state, coordination tables, and auth-keyed wipe.                   |
| `web-deploy-env/templates/Dockerfile.vite-go`      | Builds `/app/seed` wrapping `app-server seed`; app runtime has no Node.                                    |
| `web-deploy-env/deploy/compose/docker-compose.yml` | One-shot `seed` service loading `.env.app` + `.env.seed`; app loads only `.env.app`; backend health gates. |
| `web-deploy-env/scripts/deploy.sh`                 | Active backends healthy (selected optional services only) → always seed → app; fails closed.               |
| `scripts/local-stack.mjs` (via `scripts/dev.mjs`)  | Starts separate best-effort seed child with `.env.seed` + dev defaults.                                    |
| `agent-dev-env/rules/seeding.md`                   | General initialization rule; service docs own concrete interfaces.                                         |

## Compliance

- [x] Host tooling creates only directories/env and empty logical databases/roles; no service schema or content.
- [x] Auth service owns schema and settings self-initialization.
- [x] Seed creates the first-party client when absent and uses the auth
      management API for auth data and the app store for its role; no direct auth
      SQL or password hashing.
- [x] Seed registers the media/message/speech-owned contracts through auth's
      management API, fails closed on owned drift, and preserves extra minters.
- [x] Missing `ADMIN_PASSWORD` skips only account reconciliation; client and
      contract registration still run.
- [x] Seed is idempotent, env-driven, and touches only the configured client and
      account.
- [x] Bans and tombstones fail with instructions; inactive accounts enforce the
      password, then reactivate; password is enforced before role.
- [x] Seed runs after all active backend services are healthy and before the
      new app release; failure stops the new release and leaves any previous
      release running.
- [x] Long-running app loads only `.env.app`; the seed job also loads
      `.env.seed`; local dev uses a separate best-effort seed child.
- [x] Host storage is PostgreSQL, shared media `data/`+`tmp/`, and provisioned auth keys; no per-service data directories.
- [x] No migration, old-data detection, or compatibility shim.
- [x] General rule and auth-server docs have one owner each; no duplicated
      endpoint lists.
