# Configuration Architecture

- **Date:** 2026-12-29
- **Scope:** How `web-starter-app`, `web-deploy-env`, and
  `agent-dev-env/remote-dev` split configuration across env files, Compose,
  service code, and database settings.
- **Normative standard:** [`agent-dev-env/rules/config.md`](../../agent-dev-env/rules/config.md).
  This document applies that standard to this project; it does not replace it.

## Context

The project runs a Vue 3/Vite SPA, an app-owned Go server, four Go services, Caddy, a Cloudflare Tunnel,
and an optional remote-dev stack. It also supports local development, Vitest,
Playwright, direct Go binaries, CI, and a Docker Compose deployment. The same
value may need to be available in several of those contexts without becoming a
second source of truth.

The chosen model is layered:

| Layer                | Owns                                                                                                                                                                                                                                                                   | Does not own                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `.env`               | Compose interpolation, deployment identity, host paths, shared service tokens, and the app-only managed content keys/key ring (`MESSAGE_CONTENT_*`)                                                                                                                    | Service-only tuning or another service's secrets  |
| `.env.app`           | App runtime values, including app-server timeout controls                                                                                                                                                                                                              | Seed-only credentials or shared deployment values |
| `.env.seed`          | First-admin and first-boot active interrupt-profile default/override seed; loaded only by the one-shot seed job                                                                                                                                                        | App runtime values or shared deployment values    |
| `.env.media`         | Media runtime and first-boot settings seeds                                                                                                                                                                                                                            | App, auth, speech, or message values              |
| `.env.auth`          | Auth runtime, signing, and first-boot settings seeds                                                                                                                                                                                                                   | App, media, speech, or message values             |
| `.env.speech`        | Speech runtime, model paths, tuning, first-boot settings seeds, and optional phrase-profile seed (no profile by default)                                                                                                                                               | App, auth, media, or message values               |
| `.env.message`       | Message runtime, service-only cursor key, optional SMTP for verification/notification email, and first-boot settings seeds (definitions owned by [`message-server.md`](../../web-deploy-env/docs/message-server.md#settings-and-retention)); never the app content key | App, auth, or other service values                |
| `.env.remote-dev`    | Remote-dev Compose interpolation                                                                                                                                                                                                                                       | Primary deployment values                         |
| `docker-compose.yml` | Services, networks, volumes, healthchecks, security, container paths, derived service URLs, and the shared `PUBLIC_ORIGIN`                                                                                                                                             | Application defaults or secrets                   |
| Service code         | Defaults, validation and error reporting for its configuration, first-boot seeding                                                                                                                                                                                     | Deployment identity or host paths                 |
| PostgreSQL settings  | Live, structured policy after first boot                                                                                                                                                                                                                               | Initial deployment secrets                        |

The `.env*.example` files own documented variable names and comments,
following
[`documentation.md`](../../agent-dev-env/rules/documentation.md)
§1; runtime defaults and validation are owned by the consuming service code
(for app-server timeouts and the key-ring maximum, `server/internal/config` owns
the defaults and `scripts/config-check.mjs` verifies the examples agree). This
document explains the parent ownership model and points to the
submodule-owned configuration references: [`auth-server.md`](../../web-deploy-env/docs/auth-server.md#configuration),
[`media-server.md`](../../web-deploy-env/docs/media-server.md#configuration),
[`speech-server.md`](../../web-deploy-env/docs/speech-server.md#configuration-and-data),
[`message-server.md`](../../web-deploy-env/docs/message-server.md#settings-and-retention), and the
[`remote-dev` README](../../agent-dev-env/remote-dev/README.md#configuration).
It does not duplicate key lists or service-specific setting behavior.

Validation ownership follows the layered rules rather than being duplicated in
lifecycle scripts. The consuming process owns its required-value, format, range,
semantic, and secret checks and reports its own error
([`config.md` §7.1](../../agent-dev-env/rules/config.md#71-validation-ownership)).
Lifecycle scripts pass consumer-owned configuration through and retain only
script-logic, host-safety, and deployment/project identity or path guards
([`scripting.md` §9.2](../../agent-dev-env/rules/scripting.md#92-consumer-configuration-pass-through));
`deploy.sh` requires only a non-empty `DOMAIN` to derive `DEPLOYMENT_NAME`, and
`remote-dev.sh up` requires only a non-empty `REMOTE_DEV_DOMAIN` to derive
`REMOTE_DEV_PROJECT_NAME`. Required template values ship empty
([`env.md` §4](../../agent-dev-env/rules/env.md#4-required-optional-generated-and-first-boot)),
and Compose forwards consumer values empty while reserving `:?` for
script-owned invariants
([`container.md` §4](../../agent-dev-env/rules/container.md#4-environment-variables)).
Optional values and bootstrap-generated secrets/database passwords/DSNs stay
commented with explicit generation comments (for example
`# KEY=<openssl rand -hex 32>`); bootstrap fills missing generated values in
place without overwriting existing values. Optional operator-supplied secrets
carry a commented generation command but are not auto-generated. Required
values that cannot be generated (such as `DOMAIN` and `TUNNEL_TOKEN`) stay
active and empty with generation guidance; bootstrap warns rather than
pretending a placeholder is valid. Service-only runtime values, including
generic PostgreSQL pool/timing bounds and media upload protocol bounds, live in
the owning `.env.<service>` template and are read from that file.

## Design Decisions

### Keep environment variables as the runtime format

Environment variables are supported by Compose, shell lifecycle scripts, Go,
Node, CI, and tests without an additional parser. They also keep secrets out of
images and allow a per-invocation shell override. JSON/YAML runtime
configuration was rejected because it would add parsers, file mounts, a second
precedence model, and a second secret-handling path without improving the
actual configuration surface.

The one structured media value (`MEDIA_VARIANTS`) is already parsed and
validated (duplicate names/widths and the reserved `poster` name are rejected),
and auth/media/speech/message policy is structured in PostgreSQL. Fixed code-owned media
presets replace per-env quality values. There is no current need for a
structured runtime file.

### Compose is topology, not a configuration store

Compose owns services, networks, volumes, healthchecks, security settings,
container paths, and derived service URLs. Service-specific values stay in the
owning env file and reach the container through `env_file`; only shared values
are forwarded explicitly under `environment:`. Putting operator values or
secrets in the Compose template would either be overwritten by bootstrap or
require a project-owned copy that loses toolkit updates.

### The database is the live policy store

Auth, media, speech, and message expose database-backed settings APIs. Environment
values seed those settings on first boot; afterwards the database is
authoritative, and changing the env values does not rewrite stored settings.
The owning service docs define the settings and APIs; see the configuration
links above.

The app-owned active profile follows the same absent-only rule in a
consumer-owned store. `SPEECH_INTERRUPT_PROFILE` is seed-only in `.env.seed` and
is interrupt-only. When `site_config.speech_interrupt_profile` is absent, an
unset/empty value (or `interrupt`) targets the default `interrupt` profile
(label `Interrupt`, enabled, phrases `stop` and `cancel`): the seed creates it
through the speech management API only if it is missing and never rewrites an
existing profile. An explicit different profile ID must already exist and be
enabled; an invalid ID or missing/disabled target fails the seed and writes
nothing. The seed writes the selection only when the key is absent; an existing
row, including an empty value written by the admin's explicit **None**, is never
rewritten and prevents profile creation. The app runtime reads only the
database. `/admin/speech` is the live mutation path for interrupt, so changing
the active profile does not require an env change or a restart. There is no
runtime env fallback, and the shared speech service still has no implicit
default profile seed.

Message policy follows the same split: the message service's runtime settings
are seeded on first boot from `.env.message`, then the service PostgreSQL database
is authoritative (definitions and schema validation are owned by
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#settings-and-retention)).
The app owns consumer-side operational policy in `site_config` — the label
catalog (`message_labels`, defaults applied when absent; unknown stored
fields are rejected and malformed stored catalogs fall back to defaults with
a warning, never auto-rewritten; group entries have no `kind` field),
the non-admin group member cap
(`message_group_max_non_admin_members`), and server-only broadcast operation
records (`message_broadcasts`, plaintext subject/body composer records with
owner/status/revision CAS that reference staged explicit audiences by
`audienceId` and hold no group or label) — edited through `/admin/messages`
(structured non-JSON group/thread label rows plus the cap in one atomic form)
and `/admin/messages/broadcast`. The message service schema is initialized
with `IF NOT EXISTS` by its owning service; a breaking message schema change requires the guarded database schema reset
(`./deploy.sh --reset-schemas message` or the K3s equivalent), with no runtime
migration, automatic backup/restore, or compatibility path. Auth purpose definitions are
owned by the message contract at revision 3 (`message_box`, `message_send`,
`message_notifications`, owned-only `message_group_manage`, and
`message_moderation` with `action` `status`/`acknowledge`); breaking
message/auth contract changes also require the destructive auth
contract/data reset; see
[`web-deploy-env/docs/message-server.md#purpose-registration`](../../web-deploy-env/docs/message-server.md#purpose-registration)
and [`auth-initialization.md`](auth-initialization.md).

`MESSAGE_CONTENT_KEY` and the optional rotation key ring are app-only `.env`
values: the active key is generated once by bootstrap when missing;
`MESSAGE_CONTENT_PREVIOUS_KEYS` and `MESSAGE_CONTENT_MAX_KEYS` are optional
operator-supplied values. They are never copied into
`.env.app`/`.env.seed`/service env files, and Compose forwards all three only to
the app container. K3s bootstrap projects the active key and any non-empty
optional rotation keys into its stable `app-runtime-secrets` Secret (omitting
empty optional values so the app defaults apply); see
[`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md#env-initialization).
The owning config examples document names/comments, `server/internal/config`
and `server/internal/messages` own validation and behavior, and
[`messages.md`](../features/messages.md#content-key-and-configuration) owns the
manual rotation/retirement runbook and user-facing semantics.

### App-server timeouts and media upload ceiling

`APP_HTTP_*` and `MEDIA_UPLOAD_TIMEOUT` are `.env.app` values
(shell-overridable) whose names and comments are documented in
[`.env.example`](../../.env.example), defaults and validation are owned by
`server/internal/config` (with example drift checked by `config:check`), the
timeout/upload inventory by [`overview.md`](overview.md), deadline application
by `server/internal/http`, and page/UI behavior by
[`media-admin.md`](../features/media-admin.md).
`uploadTimeoutMs` on both admin media pages derives from
`MEDIA_UPLOAD_TIMEOUT`; no browser hard-coded timeout is a second owner.

Phrase-detection (`speech_phrases`) profiles are request-scoped: there is no
app-wide phrases profile, default, env variable, or `site_config` key. A
feature names the profile ID in the capability request body, and the BFF
verifies it before minting `speech_phrases`; the seed registers that purpose
from the speech contract but does not select or seed a phrases profile.

### `MEDIA_MAX_UPLOAD_MB` has two scopes

The same name appears in two files by design: `.env` is the Caddy edge cap for
`/media/uploads*`, while `.env.media` is the media service cap and first-boot
`max_upload_mb` seed. The settings are independent and the lower effective
limit applies; Caddy's value is not forwarded to the media service. The
[media service configuration reference](../../web-deploy-env/docs/media-server.md#configuration)
owns the service-side behavior.

### The config checker validates the contract

`npm run config:check` applies the deployment contract in
[`config.md`](../../agent-dev-env/rules/config.md) §7 without
changing runtime behavior. The checker script and its tests own the check
inventory; it verifies templates/real files, key placement, Compose forwarding,
app-only key isolation, configured/source default drift, and parser agreement.
CI runs it with `--allow-incomplete` because a fresh checkout has no operator
env files; a fully configured host runs it without that flag. It remains a
development/CI contract check, not a deployment preflight: runtime values are
still validated by their consuming process.

## Blueprint

| File                                                 | Role                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.env.example`                                       | Parent app runtime guidance (including timeout controls and `LOG_LEVEL`) appended to a new `.env.app`, plus pointer for app-only `MESSAGE_CONTENT_*` (owned by `.env`)                                 |
| `.env.seed.example`                                  | Parent seed-only template (first admin and active interrupt-profile default/override) copied verbatim to a new `.env.seed`                                                                             |
| `web-deploy-env/deploy/compose/.env.example`         | Shared deployment and Compose interpolation values, required active-empty values (`DOMAIN`, `TUNNEL_TOKEN`), generated DB passwords/DSNs/tokens, app-only `MESSAGE_CONTENT_KEY`, and key-ring comments |
| `web-deploy-env/deploy/compose/.env.app.example`     | Generic app runtime template (including generic PostgreSQL pool bounds) prepended to a new `.env.app`                                                                                                  |
| `web-deploy-env/deploy/compose/.env.seed.example`    | Generic seed-only fallback template when no parent `.env.seed.example` exists                                                                                                                          |
| `web-deploy-env/deploy/compose/.env.media.example`   | Media runtime and first-boot seeds, generic PostgreSQL pool/timing bounds, and `MEDIA_UPLOAD_*` protocol bounds                                                                                        |
| `web-deploy-env/deploy/compose/.env.auth.example`    | Auth runtime, signing, first-boot seeds, and generic PostgreSQL pool bounds                                                                                                                            |
| `web-deploy-env/deploy/compose/.env.speech.example`  | Speech runtime, model paths, tuning, generic PostgreSQL pool/timing bounds, first-boot seeds and optional phrase-profile seed                                                                          |
| `web-deploy-env/deploy/compose/.env.message.example` | Message runtime, generic PostgreSQL pool/timing bounds, generated `MESSAGE_CURSOR_KEY`, optional SMTP for verification/notification email, and first-boot settings seeds                               |
| `web-deploy-env/deploy/k3s/.env.k3s-fleet.example`   | Authoritative fleet commander connection/profile keys (all optional/commented); real `.env.k3s-fleet` is gitignored mode 600                                                                           |
| `agent-dev-env/remote-dev/.env.remote-dev.example`   | Remote-dev interpolation values                                                                                                                                                                        |
| `docs/architecture/logging.md`                       | Parent app-server logging events, `LOG_LEVEL`, and redaction contract                                                                                                                                  |
| `web-deploy-env/deploy/compose/docker-compose.yml`   | Primary service topology and explicit forwarding                                                                                                                                                       |
| `agent-dev-env/remote-dev/docker-compose.yml`        | Remote-dev topology                                                                                                                                                                                    |
| `scripts/config-check.mjs`                           | Contract checker used locally and in CI                                                                                                                                                                |
| `scripts/env.mjs`                                    | Shared Node env parser used by the dev runner, Playwright, and the checker                                                                                                                             |
| `web-deploy-env/scripts/lib/env.sh`                  | Shell env parser and writer helpers                                                                                                                                                                    |
| `web-deploy-env/scripts/deploy.sh`                   | Deploy lifecycle (including guarded schema reset), including the seed stage                                                                                                                            |
| `.github/workflows/ci.yml`                           | Config contract and primary Compose validation                                                                                                                                                         |
| `.github/workflows/remote-dev.yml`                   | Remote-dev shell regression, verbatim env copy/validate, and Compose validation                                                                                                                        |

A new `.env.app` is created from the toolkit `.env.app.example` plus the
parent `.env.example` guidance verbatim; a new `.env.seed` is copied verbatim
from the parent `.env.seed.example` (the toolkit template is the fallback when
no parent example exists). Existing files are never overwritten;
`setup.sh` only appends missing active parent keys additively to an existing
`.env.app`/`.env.seed`. `ADMIN_USERNAME` and `ADMIN_PASSWORD` are empty on
creation and hard-required by `config:check` once the deployment is configured.
The app service loads only `.env.app`; the one-shot seed job loads `.env.app`
then `.env.seed`. No key may appear in both files.

## Precedence

The resolution order is owned by
[`config.md`](../../agent-dev-env/rules/config.md) §6 and
applied to env files by
[`env.md`](../../agent-dev-env/rules/env.md) §6.
Project-specific consequences:

- `deploy.sh` and `remote-dev.sh` persist generated values in the owning env
  file. A shell export is a per-invocation override, never persisted or
  rejected for differing from the file; lifecycle scripts pass the effective
  value through and consumers validate it (`env.md` §7).
- Compose `deploy.sh` requires a non-empty `DOMAIN` only to derive
  `DEPLOYMENT_NAME`; K3s reads the same shared `.env DOMAIN` and derives
  `PUBLIC_ORIGIN`/identity via the shared formula (no values-file
  `publicOrigin`); `remote-dev.sh up` requires a non-empty `REMOTE_DEV_DOMAIN`
  only to derive `REMOTE_DEV_PROJECT_NAME`. Other missing or invalid deployment values are not
  preflighted by lifecycle scripts or Compose; the app, seed, services, and
  cloudflared report their own configuration errors.
- PostgreSQL is the only deployed and local-development database. Each service
  receives a `DATABASE_URL` DSN for its own logical database (`app`, `auth`,
  `media`, `message`, `speech`) and role (`*_app`). Compose generates/forwards
  those DSNs from the shared `postgres` service. Local development and E2E use
  the parent-owned rootless local PostgreSQL helper (`scripts/local-postgres.mjs`)
  in a dedicated `dev` or `e2e` profile to start PostgreSQL 17 as the non-root
  user on loopback with a private Unix socket and `.cache/` data (mode `0700`),
  render active roles through `compose_state.py emit-initdb`, and provision
  them through `web-deploy-env/docker/initdb/01-provision.sh`. The `dev` profile
  reuses persistent `.cache/local-postgres` data with local-only deterministic
  credentials independent of operator `.env` secrets and injects local DSNs
  into its children; explicit DSNs remain meaningful only for manually running
  an individual service outside the dev runner. The `e2e` profile creates a
  disposable cluster under `.cache/e2e/postgres` on `E2E_POSTGRES_PORT` with
  per-run random role credentials and fresh per-run `e2e_*` logical databases,
  and cleans it on exit/signals. There is no external host-database admin URL
  contract. Optional PostgreSQL pool/timing bounds
  (`DATABASE_MAX_OPEN_CONNS`, `DATABASE_MAX_IDLE_CONNS`,
  `DATABASE_LOCK_MAX_CONNS`, `DATABASE_CONN_MAX_LIFETIME`,
  `DATABASE_CONN_MAX_IDLE_TIME`, `DATABASE_HEALTH_CHECK_PERIOD`) are owned by
  the consuming service and live in its `.env.<service>` template (Compose does
  not forward them from `.env`; K3s charts inject values/chart defaults). There
  are no `*_DB_PATH` aliases or SQLite files. PostgreSQL host data lives under
  `HOST_POSTGRES_DATA_DIR` (default `./data/postgres`, host-user-owned mode
  `0700`; Compose runs the official image as `1000:1000` so the bind mount
  remains removable without sudo). Media keeps durable `data/` and scratch
  `tmp/` under the shared media root;
  `tmp/` is excluded from backups and cleared on schema/protocol cutover or
  restore, not on rollout. Auth keys live in the required mode-`0700` `AUTH_KEY_DIR` (host
  `HOST_AUTH_KEY_DIR`, mounted read-only in containers; provisioned by the
  auth-keys lifecycle, never self-initialized by a serving replica).
- Backup policy (`BACKUP_PERIOD`, `BACKUP_RETENTION_DAYS`, `BACKUP_MAX_BYTES`)
  lives in the shared project `.env` for both Compose and K3s; defaults, bounds,
  and the plain systemd-intersection `BACKUP_*` grammar are owned by
  `web-deploy-env/scripts/lib/backup-config.sh` and
  `web-deploy-env/scripts/lib/env.sh` (documented in
  `web-deploy-env/docs/backup-restore.md`), and `web-deploy-env/deploy/compose/.env.example`
  carries the authoritative template comments. There is no retention-count key
  or K3s values-file backup block. `BACKUP_DIR` and `BACKUP_DRY_RUN` configure
  host backup scripts only. Auth signing-key archives are plaintext sensitive
  backup data protected by backup-repository permissions and encrypted off-site
  copies; backup repository access is accepted as equivalent to signing-key
  access, and old `.tar.gz.age` archives are unsupported.
- The shared local stack runner (`scripts/local-stack.mjs`, invoked by thin
  `scripts/dev.mjs` and `scripts/e2e-dev.mjs` entrypoints) scopes each child
  environment for both profiles: system pass-through keys, then that child's
  owned env file and profile defaults, then shell overrides for that child's
  owned keys (including `.env.app` timeout keys), then explicit local wiring.
  The shared `.env` is read only to resolve shared service tokens and app-only
  managed content keys (`MESSAGE_CONTENT_KEY`, `MESSAGE_CONTENT_PREVIOUS_KEYS`,
  `MESSAGE_CONTENT_MAX_KEYS`); it is never injected wholesale. The
  app-server/Vite children receive curated app settings and loopback URLs; the
  seed child receives that app wiring plus `.env.seed` and seed-only shell
  overrides; media, auth, and message children receive their own env files,
  owned shell overrides, and explicit loopback/port/data wiring, with app-only
  content keys and seed credentials stripped. The dev profile does not start
  speech or fake fixtures, whose deployment env loads from `.env.speech` when
  speech runs separately. Empty values are unset (`env.md` §4).
- Local Vite (`APP_VITE_PORT`), app-server (`APP_SERVER_PORT`), and service
  ports are shell-only overrides around the local defaults owned by
  `scripts/dev-defaults.mjs`; `.env`/`.env.app` values do not change local dev
  ports. Production `APP_SERVER_PORT` interpolation is owned by Compose and its
  documented default by `web-deploy-env/deploy/compose/.env.example`;
  `APP_VITE_PORT` is never a deployment variable. The parent `.env.example`
  documents local override behavior without making `.env.app` a port source.
- `MESSAGE_API_TOKEN`, `MEDIA_API_TOKEN`, and `AUTH_API_TOKEN` resolve from the
  shell, then `.env`, then the local dev default, and go only to the children
  that need them; `SPEECH_API_TOKEN` resolves from the shell or `.env` with no
  local speech default. `MESSAGE_CURSOR_KEY` resolves from the shell, then
  `.env.message`, then the dev-only 32-byte default and is passed only to the
  message child (the service rejects missing/blank token or missing/short
  cursor key at startup). `MESSAGE_CONTENT_KEY`,
  `MESSAGE_CONTENT_PREVIOUS_KEYS`, and `MESSAGE_CONTENT_MAX_KEYS` resolve from
  the shell, then `.env`, and are passed only to the Go app-server child when
  present; when absent they are omitted so managed/plaintext server operations
  fail closed. They are stripped from Vite, media, auth, message, and seed
  environments, and the E2E runner generates fresh content-key values.
- **`PUBLIC_ORIGIN` ownership and precedence:** the shared canonical public
  origin used to build message verification links, metadata-only notification
  links, validate message verification-link origins, and check Speech browser
  `Origin` headers is Compose/runtime-owned, not derived from request headers
  or duplicated in service env templates. Compose forwards
  `PUBLIC_ORIGIN=https://${DOMAIN}` to the app, message, and speech containers.
  Local dev defaults it to `http://localhost:<APP_VITE_PORT>` using the
  dev-runner port (honoring only a shell `PUBLIC_ORIGIN` override and ignoring
  `.env`/`.env.app`/`.env.message` values); E2E sets
  `http://127.0.0.1:${E2E_PORT}`. It must be one canonical
  `http://`/`https://` origin (lowercase host, no trailing slash, no path,
  query, fragment, or explicit default port; see
  [Messages](../features/messages.md)). The app builds verification and
  default-root notification links from it; the message service requires it at
  startup and renders queued notification links at claim time from the current
  canonical origin plus an optional validated path-only `notificationPath`
  (stored SQL NULL when absent). It does not derive SMTP sender identity from
  `PUBLIC_ORIGIN`; `MESSAGE_SMTP_FROM`, `MESSAGE_SMTP_USERNAME`, and
  `MESSAGE_SMTP_PASSWORD` are configured explicitly in `.env.message` when
  email is enabled.
  Speech also requires it at startup for browser `Origin` checks. Media does
  not read `PUBLIC_ORIGIN`; it serves relative routes and constructs no public
  URLs.
- `npm run test:e2e` loads `.env` + `.env.app` + `.env.seed` in
  `scripts/run-e2e.mjs` for its own credential preparation, then generates a
  disposable local PostgreSQL cluster and per-run `e2e_*` logical databases
  with local-only credentials and the
  `E2E_PORT`/`E2E_SERVER_PORT`/`E2E_MEDIA_PORT`/`E2E_AUTH_PORT`/
  `E2E_SPEECH_PORT`/`E2E_MESSAGE_PORT`/`E2E_SMTP_PORT`/`E2E_SMTP_HTTP_PORT`/
  `E2E_POSTGRES_PORT` loopback ports (owned by `scripts/ports.mjs`). It also
  generates per-run `AUTH_API_TOKEN`, `MEDIA_API_TOKEN`, `SPEECH_API_TOKEN`,
  `MESSAGE_API_TOKEN`, `MESSAGE_CURSOR_KEY`, and app-only
  `MESSAGE_CONTENT_KEY` values. The shared stack's explicit `e2e` profile (no
  hidden `E2E` switch) pins `PUBLIC_ORIGIN`/`AUTH_ISSUER` to
  `http://127.0.0.1:${E2E_PORT}`, starts fake SMTP and fake speech fixtures,
  sets `AUTH_HOST`/`MEDIA_HOST`/`MESSAGE_HOST` to loopback, deletes SMTP
  credentials from the E2E message env, and applies fresh message database
  first-boot seeds (rate limits, resend cooldown, GC interval, email backoff).
  These are not deployment configuration and use `APP_SERVER_PORT` (with Vite
  on `E2E_PORT`); all disposable state stays under `.cache/e2e`. Both profiles
  scope child environments through the same ownership rules, so the app server
  does not receive seed credentials or service-only keys.

## Compliance Checklist

- [x] Secrets stay out of images, Compose, templates, and version control.
- [x] Real env files are mode `600` and gitignored.
- [x] Required values ship empty (required live in `.env`: `DOMAIN`,
      `TUNNEL_TOKEN`); optional, generated, and
      operator-supplied secret values ship commented with explicit generation
      commands/markers; bootstrap generates commented secrets/passwords/DSNs in
      place without overwriting existing values; service-only runtime bounds live
      in the owning `.env.<service>` template.
- [x] Lifecycle scripts and Compose pass consumer-owned configuration through;
      scripts keep only script-owned identity/path guards, each consuming process
      owns validation and its error, and `config:check` remains a CI contract check
      rather than a deploy preflight.
- [x] New `.env.app`/`.env.seed` files include the parent `.env.example`/
      `.env.seed.example` guidance; existing files are never overwritten and
      `setup.sh` only appends missing active parent keys; the toolkit bootstrap
      remains copy-on-create.
- [x] `ADMIN_USERNAME`/`ADMIN_PASSWORD` are hard-required once configured; the
      app service never loads `.env.seed`, and the checker rejects a key defined in
      both `.env.app` and `.env.seed`.
- [x] `MEDIA_MAX_UPLOAD_MB` documents its two scopes and lower-of-two behavior.
- [x] Unknown media keys are reported by `config:check` like any other unknown
      key; current transcode/limit seeds are documented in `.env.media.example` and
      match Go source reads.
- [x] Each service initializes its current PostgreSQL schema itself under a
      startup advisory lock; schema details are in the service docs and media
      records keep durable `data/` separate from backup-excluded `tmp/`.
- [x] The message service initializes its current schema with
      `IF NOT EXISTS`; required `MESSAGE_API_TOKEN` and `MESSAGE_CURSOR_KEY`
      startup failure, explicit envelope/protection contract, app-only
      `MESSAGE_CONTENT_KEY` and optional rotation key ring (`.env` only,
      Compose app-only, active key bootstrap-generated and rotation ring
      operator-supplied, K3s stable Secret projection, redacted isolation
      checks),
      owner-only broadcast composer/runner workflow,
      and app `site_config` message label/cap/broadcast keys are documented with
      the service settings split and auth/data reset requirements.
- [x] First-boot seeds are labeled and point to the settings API.
- [x] Long-running services load only their own env file; the one-shot seed
      job also loads `.env.seed`; shared values are forwarded explicitly.
- [x] The config checker validates templates, real files, Compose
      interpolation, source readers, and parser agreement.
- [x] CI validates the primary and remote-dev Compose models.
- [x] No JSON/YAML runtime parser, Compose-only migration, or compatibility
      alias exists.
