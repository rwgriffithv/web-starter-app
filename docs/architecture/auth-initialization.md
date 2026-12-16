# Auth Initialization

- **Date:** 2026-12-11
- **Scope:** First-account and resource-contract initialization for the demo web
  app and the `agent-dev-env` remote-dev web app, including missing-database
  bootstrap and host-persistent storage.

## Context

The two web apps share the same auth service and trust model but initialized
accounts differently. The demo app originally seeded at startup from `.env.app`,
which kept `ADMIN_PASSWORD` in the long-running web process and treated a seed
failure as a warning. Remote-dev already used a one-shot `seed` job with
fail-closed ordering, but stored its auth database outside the project, while
the demo used `./data`. The result was two executors, two credential postures,
and two storage stories for one shared procedure.

The auth service owns identities and credentials; each app owns its roles. The
remote-dev shell is a trusted local shell, not a sandboxed tenant: env files and
project data are host-owned and readable by that shell. The storage split below
is backup/reset hygiene, not a shell-compromise boundary.

## Design Decisions

### Four-stage procedure

1. **Provision (host tooling):** create env files and empty, correctly-owned
   data directories. Never create or write a database file.
2. **Self-initialize (auth service):** create the current schema, seed missing
   settings rows from `.env.auth`, and serve health. An empty directory is
   valid.
3. **Initialize the account and resource contracts (one-shot seed job):** after
   auth, media, and speech are healthy and before the new app release serves,
   create the app's first-party client if it is absent, reconcile only the
   env-configured account through the auth management API, then register the
   media- and speech-owned capability contracts and add this app as a minter.
   The demo app also seeds its optional active interrupt profile selection from
   `.env.seed` when the app database has no selection yet, and writes its
   app-owned `admin` role. An existing client or active interrupt-profile
   selection is operator-owned and left untouched. The job never opens the
   auth SQLite file.
4. **Serve:** start the long-running app without the seed password in its
   process environment.

### One-shot init job, same image

Both stacks use a one-shot job from the app release, run with
`docker compose --profile seed run --rm`. `deploy.sh` starts auth, media, and
speech, waits for health, runs the seed, and only then starts (or restarts) the
app. `remote-dev.sh up` starts auth and speech, waits for health, runs the
seed, and only then starts (or restarts) the stack. A failed seed stops the new
release; a previously running release keeps serving. No stopped seed container
remains for the health wait.
Compose health is the primary gate; the demo seed also re-checks
`/healthz` with a bounded retry before account work. The demo job is compiled
from `scripts/seed.ts` to `dist/scripts/seed.js` and reuses
`src/lib/initial-admin.ts`, `src/lib/media-contract.ts`, and
`src/lib/speech-contract.ts`; there is no second auth-call, role, or contract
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

Any stage failure fails the production seed. The development startup fallback
keeps account seeding independent: a media outage or contract-drift warning does
not block the dev server, but private capability reads fail closed until the
shared seed succeeds.

### Credential separation

The demo app service loads only `.env.app` for normal runtime values. The
one-shot seed service loads `.env.app` plus `.env.seed`; `.env.seed` is the only
file containing `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_NAME`, so the
long-running app never receives them. `AUTH_CLIENT_ID` and its optional
`AUTH_CLIENT_AUDIENCES` live in `.env.app` because both the app (login) and the
seed (client registration) need the same client identity. There is no entrypoint
filter and no credential marker. `AUTH_API_TOKEN` remains in the app because its
admin UI uses the management API; that is an app capability, not a seed
credential. The seed job also receives `MEDIA_SERVICE_URL` and `MEDIA_API_TOKEN`
so it can read the contract through media's management API; the media token
stays server-side. Optional `MEDIA_CAPABILITY_SESSION_MINTERS` and
`MEDIA_CAPABILITY_SERVICE_MINTERS` entries are additional clients to authorize,
never a replacement for the app's own minter. If a media purpose requires
introspection, the seed also needs to see that the verifier secret is configured
and fails before changing auth when it is absent.
The remote-dev seed separately receives `REMOTE_DEV_SPEECH_URL` and
`REMOTE_DEV_SPEECH_API_TOKEN` to fetch the speech contract, register all
exposed purposes (including `speech_phrases` when present), and verify the
configured interrupt phrase profile; the speech token is seed-only. Remote-dev's
capability BFF still mints no `speech_phrases` capability and its voice UI does
not configure phrase detection.
Remote-dev already gave the long-running app no password, management token, or
tunnel token in its process environment (the mounted env file remains readable
under the accepted trust model). Its app receives only the speech URL and
interrupt phrase profile, never the speech management token. Logs contain
identifiers and outcomes, never passwords or tokens.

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
- Leave other accounts untouched. The demo is multi-user: a missing configured
  username with other accounts present is skipped, not renamed. Remote-dev owns
  exactly one account, so it may rename the sole account in place (keeping its
  `sub`) or refuse when several exist.
- Empty `ADMIN_PASSWORD` skips only account reconciliation; the client and
  media/speech contract/minters are still registered. Remote-dev requires its
  password before `up`.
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

### Storage deconfliction

- Demo: `./data/` (`data/app`, `data/media`, `data/auth`, and config-only
  `data/speech`), owned by the app project.
- Remote-dev: `agent-dev-env/data/auth` and `agent-dev-env/data/speech`,
  owned by the remote-dev project. The speech volume holds configuration only;
  no audio, transcripts, or TTS output is stored. The host script permits
  project-local paths only under
  `agent-dev-env/data/<subdir>`, rejects `agent-dev-env/data` itself and the
  primary app's `./data`, and still accepts a dedicated absolute path. The
  remote auth DB is gitignored by `agent-dev-env/.gitignore` and backed up
  manually; the demo auth DB is part of `backup.sh`.
- Remote-dev's previous default, `$HOME/.local/share/agent-dev-env/remote-dev/auth`,
  is retired and is not read. Delete the old directory deliberately after any
  needed backup, and update or remove an explicit `REMOTE_DEV_AUTH_DATA_DIR`
  that still points there. No migration or old-data detection is added.
- `.opencode-state` is unchanged: it is shared OpenCode session data, not auth
  data.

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
| `src/lib/speech-contract.ts` | Fetch/validate the speech-owned contract, reject speech-owned drift, register absent purposes (including `speech_phrases`), and union the app minter; also the server-only management client for the capability BFF, requested-profile verification, and `/admin/speech` reads/writes. |
| `src/lib/speech-active-profile.ts` | App-owned active **interrupt** profile in `site_config`, including the absent-only seed from `.env.seed` and the admin upsert. Phrase-detection profiles are request-scoped and have no app key. |
| `src/lib/auth-client.ts` | Typed management helpers (`findClient`, `upsertClient`, capability purpose read/upsert/minter-union, `findDeletedUserByUsername`, `setUserActive`, `resetUserPassword`). |
| `web-deploy-env/templates/Dockerfile.ts` | Runs `build:seed --if-present`; copies `dist/` into the production image. |
| `web-deploy-env/templates/docker-compose.yml` | One-shot `seed` service that loads `.env.app` + `.env.seed`; app service loads only `.env.app`; auth, media, and speech health gates. |
| `web-deploy-env/scripts/deploy.sh` | Auth, media, and speech healthy → seed → app; fails closed. |
| `agent-dev-env/scripts/remote-dev.sh` | Same auth + speech → seed → stack order; project-local auth and speech data paths and guards. |
| `agent-dev-env/remote-dev/docker-compose.yml` | One-shot seed job with auth and speech health gates; project-local auth and speech volume comments. |
| `agent-dev-env/rules/seeding-standards.md` | General rule; service docs own their concrete interfaces. |

## Compliance

- [x] Host tooling creates only directories and env; no database content.
- [x] Auth service owns schema and settings self-initialization.
- [x] Seed creates the first-party client when absent and uses the auth
  management API for auth data and the app's own data layer for its role; no
  direct auth SQL or password hashing.
- [x] Seed registers the media-owned contract through auth's management API,
  fails closed on media-owned drift, and preserves extra minters.
- [x] Missing `ADMIN_PASSWORD` skips only account reconciliation; client and
  contract registration still run.
- [x] Seed is idempotent, env-driven, and touches only the configured client and
  account.
- [x] Bans and tombstones fail with instructions; inactive accounts enforce the
  password, then reactivate; password is enforced before role.
- [x] Seed runs after auth, media, and speech health and before the new app
  release; failure stops the new release and leaves any previous release
  running.
- [x] Long-running demo app loads only `.env.app`; the seed job loads
  `.env.seed`, and remote-dev app has no seed secrets.
- [x] Storage is project-local and deconflicted: `./data` vs
  `agent-dev-env/data`.
- [x] No migration, old-data detection, or compatibility shim.
- [x] Dev startup fallback is development-only.
- [x] General rule and auth-server docs have one owner each; no duplicated
  endpoint or env lists.
