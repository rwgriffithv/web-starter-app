# Web Starter App

A production-ready Next.js starter application demonstrating the integration of two infrastructure toolkits as Git submodules:

- **[`agent-dev-env`](agent-dev-env/)** — Agentic development environment (Dev Container, skills, shared rules)
- **[`web-deploy-env`](web-deploy-env/)** — Deployment infrastructure (Docker, Caddy, Cloudflare Tunnel, SQLite)

Designed to be forked. The starter gives you a working Next.js 16 app with admin dashboard, SQLite database, authentication, and a complete Docker-based deployment pipeline out of the box.

---

## What You Get

| Layer | Technology | Provided By |
|---|---|---|
| **Application** | Next.js 16 (App Router), TypeScript 6 strict | Parent project |
| **Runtime** | Node.js 26.15.1 on Debian 13 (trixie) | Parent pin + `web-deploy-env` base |
| **Database** | SQLite via better-sqlite3 (WAL mode) | Parent project |
| **Auth** | Shared auth service (accounts, password login, opaque sessions, JWKS access tokens); app owns roles | `web-deploy-env` + parent client |
| **Speech** | Shared speech service (streaming STT, detection-only phrase matching on finalized text, ASR interrupt detection, and Piper/VITS TTS); capability-gated recognition/synthesis routes, edge-public client assets, backend-only management | `web-deploy-env` + parent client |
| **Message** | Shared message service (backend-only opaque envelope storage with sealed cursors, durable groups include fresh direct groups, flat root-bound threads with async fan-out, one-shot explicit audiences, recipient-controlled metadata-only notification email, durable notification/fan-out queues, block-only content filtering, manual warnings, messaging-scoped bans, moderation directory aggregates, required service token, contract revision 3 capability API) plus the parent `/messages` inbox/outbox, unified `/messages/conversations` E2EE/managed/plaintext flows, browser self-custody crypto and recovery, notification preferences/mutes, moderation status banner, label catalog, admin read-only all-group visibility, sender-only failed-fanout retry, composer-driven broadcasts, and `/admin/messages` moderation panels including the block-word list and searchable moderation directory | `web-deploy-env` + parent UI |
| **Development** | Dev Container, agent skills | `agent-dev-env` |
| **Testing** | Playwright (E2E), Vitest (unit) | Parent project |
| **Deployment** | Docker Compose, Caddy, Cloudflare Tunnel, backups | `web-deploy-env` |

---

## Directory Structure

See [docs/architecture/project-structure.md](docs/architecture/project-structure.md) for the directory tree. That document is the single source of truth for the parent layout; the template sync contract is owned by [`web-deploy-env/docs/lifecycle-scripts.md`](web-deploy-env/docs/lifecycle-scripts.md).

---

## Setup

```bash
# 1. Clone with submodules
git clone <repo-url> && cd web-starter-app
git submodule update --init --recursive

# 2. One-command setup (run on host, not in devcontainer). Initializes the
#    submodules, runs each toolkit's setup-host.sh + bootstrap.sh in dependency
#    order (web-deploy-env first), and creates .env, .env.app, .env.seed,
#    .env.media, .env.auth, .env.speech, and .env.message from the toolkit
#    templates with required values left empty.
./setup.sh

# 3. Configure the deployment and app env values:
#    - set DOMAIN and TUNNEL_TOKEN in .env; bootstrap generates the app-only
#      MESSAGE_CONTENT_KEY (64 lowercase hex) there exactly once
#    - set ADMIN_USERNAME and ADMIN_PASSWORD in .env.seed (setup.sh adds them
#      empty and config:check requires them once configured)
#    - append optional app values from .env.example manually if used
#      (do not copy over .env.app; never copy MESSAGE_CONTENT_KEY there)
$EDITOR .env .env.seed

# 4. Open in VS Code → Reopen in Dev Container
# 5. Install project dependencies inside the devcontainer
npm ci
# 6. Start developing (the dev-only startup fallback creates the first admin
#    from .env.seed credentials; production uses the one-shot seed job)
npm run dev
```

<details>
<summary>Advanced: run the toolkit scripts manually</summary>

```bash
# web-deploy-env first: the agent image builds on its base images.
./web-deploy-env/scripts/setup-host.sh
./web-deploy-env/scripts/bootstrap.sh
./agent-dev-env/scripts/setup-host.sh
./agent-dev-env/scripts/bootstrap.sh
```
</details>

---

## Development

### Quick Start

Host-only npm commands require Node `26.15.1` (`.nvmrc`); `npm ci` fails on the
wrong major because `engines.node` is enforced by `.npmrc`. Run
`npm run check:node` to verify the host, CI, and container pins agree.

```bash
npm ci             # install locked dependencies inside the devcontainer
npm run dev        # Next.js dev server (PORT, default 3000, HMR)
npm test           # Vitest unit tests
npm run test:e2e   # Playwright headless E2E tests
```

Local development and browser E2E run as native processes inside the devcontainer and do not require host Docker; host setup, deployment, backup, and restore remain host-only commands.

`npm run dev` also starts the shared media, auth, and message servers when their `go.mod` is present (the Go toolchain must be on `PATH`; `npm run message:dev` starts only the message service and `npm run dev:app` starts only Next.js). In the default `all` mode the Go services start and are health-waited before Next.js so dev contract registration succeeds on a cold build; a health failure aborts before Next starts. Local dev supplies a loopback `PUBLIC_ORIGIN` (`http://localhost:${PORT}`), resolves an app-only `MESSAGE_CONTENT_KEY` from the shell or `.env` (stripped from media/auth/message/seed children; when absent it is omitted so managed/plaintext server operations fail closed), and runs message with SMTP disabled unless `.env.message` configures it. For browser tests, `npm run test:e2e` starts its own disposable stack instead of attaching to the developer server: it builds the seed and Go services, starts auth, media, message, Next.js, a test-only speech fixture (management routes plus a scripted recognition WebSocket; no browser client or synthesis), and a test-only loopback fake SMTP/HTTP sink for address verification and notification-email capture, and keeps all state under `.cache/e2e`. It never reads or deletes `data/` or `.next/`.

A second dev checkout (clone or `git worktree`) runs alongside this one by setting the loopback ports in its own `.env` (each directory has its own `.env*`, `data/`, and `node_modules`) or overriding them in the shell:

```bash
PORT=3100 MEDIA_PORT=8181 AUTH_PORT=8182 MESSAGE_PORT=8184 npm run dev
```

`npm run test:e2e` uses fixed non-default ports (`E2E_PORT=3100`, `E2E_MEDIA_PORT=3181`, `E2E_AUTH_PORT=3182`, `E2E_SPEECH_PORT=3183`, `E2E_MESSAGE_PORT=3184`, `E2E_SMTP_PORT=3185`, `E2E_SMTP_HTTP_PORT=3186`), refuses the developer default ports, and refuses to start when one is occupied. Two E2E runs in one workspace are also blocked by a PID lock; set the `E2E_*` port variables in a second checkout only when the other run has finished.

The E2E wrapper loads `.env` + `.env.app` + `.env.seed` with the same precedence as the dev runner (the shell wins), including `ADMIN_USERNAME`/`ADMIN_PASSWORD`. It uses the documented dev defaults (`admin`/`admin-password`) only when both are absent; a partial pair fails with an actionable message. The wrapper generates per-run `SPEECH_API_TOKEN`, `MESSAGE_API_TOKEN`, `MESSAGE_CURSOR_KEY`, and app-only `MESSAGE_CONTENT_KEY` values, seeds fresh auth and message databases (test-only rate-limit/resend-cooldown/GC settings; contract revision 3 with five message purposes registered directly), and runs message with `PUBLIC_ORIGIN` pinned to `http://127.0.0.1:${E2E_PORT}` and SMTP pointed at the fake sink. The serial message suite covers signed-out/old-route gates, plaintext and managed flows, E2EE identity/recovery/group setup/two-phase send/decrypt/restore, P21 reset, admin read-only three-way visibility and sender-only retry, recipient notification preferences/mutes and metadata-only email, P19 first-reply threads/flat replies and a board-style plaintext group, the admin broadcast composer auto-runner, block-word filtering on app-readable sends with E2EE unscanned, manual warnings and messaging bans independent of account bans, the moderation directory search/filter/sort/pagination and auth fallback, cursor pagination recovery, and the auth wipe helper. Chromium is cached under `.cache/ms-playwright`; `npm run e2e:install` warms it without running the suite.

To exercise the production seed path locally, start auth, media, and message first (for example `npm run auth:dev`, `npm run media:dev`, and `npm run message:dev`), load the same env with `AUTH_SERVICE_URL`, `MEDIA_SERVICE_URL`, and `MESSAGE_SERVICE_URL` pointed at loopback, then compile and run the command. Speech contract seeding is skipped when `SPEECH_SERVICE_URL` is unset; local `npm run dev` does not start speech, and its dev fallback registers media and message contracts on startup:

```bash
set -a; . ./.env; . ./.env.app; . ./.env.seed; set +a
export AUTH_SERVICE_URL="http://127.0.0.1:${AUTH_PORT:-8082}"
export MEDIA_SERVICE_URL="http://127.0.0.1:${MEDIA_PORT:-8081}"
export MESSAGE_SERVICE_URL="http://127.0.0.1:${MESSAGE_PORT:-8084}"
npm run build:seed
npm run seed
```

The command exits non-zero on `unavailable`; `skipped-no-password` and `skipped-existing-users` are successful skips. A missing `ADMIN_USERNAME` outside development is `unavailable`, even when `ADMIN_PASSWORD` is also empty. The Docker path runs the same compiled file through the compose `seed` service.

### Configuration

Configuration is split by ownership across `.env`, `.env.app`, `.env.seed`, `.env.media`, `.env.auth`, `.env.speech`, `.env.message`, and `.env.remote-dev`. The `.env*.example` files are the authoritative key lists; [Configuration Architecture](docs/architecture/configuration.md) owns the ownership model, precedence, and the media upload-cap behavior. After toolkit bootstrap, `setup.sh` appends the parent's active `.env.example` keys to `.env.app` and `.env.seed.example` keys to `.env.seed` additively. Lifecycle scripts and Compose do not preflight consumer-owned configuration; each consuming process validates its own values and reports its own error, while `deploy.sh` checks only that `DOMAIN` is non-empty to derive the deployment identity.

Validate the contract before deploying:

```bash
npm run config:check
npm run config:check -- --allow-incomplete   # fresh checkout with empty required values
```

### Key Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start dev server with hot reload |
| `npm run build` | Production build |
| `npm run build:seed` | Compile the one-shot seed command to `dist/` |
| `npm run seed` | Run the seed command against the env in the current shell |
| `npm run test:seed` | Run the compiled seed twice against a stub auth service (smoke test) |
| `npm test` | Run unit tests (Vitest) |
| `npm run config:check` | Validate env-file contracts: template shape, real-file mode/ignore state, Compose and source key coverage, and parser agreement |
| `npm run test:e2e` | Run E2E tests (Playwright, isolated `.cache/e2e` stack) |
| `npm run e2e:install` | Install the cached Chromium build without running E2E |
| `npm run typecheck` | TypeScript strict-mode check |
| `npm run typecheck:test` | TypeScript check for tests and test helpers |
| `npm run lint` | ESLint |
| `npm run check:node` | Verify `.nvmrc`, `engines`, `.npmrc`, `@types/node`, the base-image pin, and the running Node version |
| `./deploy.sh` | Build, run the one-shot seed job, and deploy via Docker |
| `./down.sh` | Stop all services |
| `./backup.sh` | Back up the data directories of the data-owning services present in the current Compose model |
| `./restore.sh` | Restore a same-shape backup (the archive's data paths must match the present services; services must be stopped; data dirs empty) |

---

## Architecture

### Application

A standard Next.js 16 App Router project with a public site and an admin dashboard. Authentication is delegated to the shared auth service (`web-deploy-env/auth-server/`): per-user Argon2id passwords, login rate limits, an opaque revocable session credential, and short-lived Ed25519 access tokens verified through JWKS. This app stores only the identity `sub` plus its own role assignments (`user_roles`). See [docs/features/authentication.md](docs/features/authentication.md) and [web-deploy-env/docs/auth-server.md](web-deploy-env/docs/auth-server.md).

### Media

The app uses the shared media service through server-side `MediaManifest` reads
and strict runtime guards. Images render as responsive `<picture>` elements
(AVIF → WebP → JPEG); videos render ready sources ordered AV1+Opus WebM then
H.264/AAC-LC MP4 with a native JPEG poster baseline and an AVIF/WebP/JPEG
poster overlay; audio renders Ogg Opus then AAC-LC M4A sources. Originals are
never primary UI playback. Slow video/audio derivatives run as durable
media-server jobs with bounded worker classes and queues, and pages with pending
derivatives refresh through a bounded client leaf that pauses while
user-initiated media playback is active (decorative autoplaying backgrounds
keep refreshing so they adopt the ready source set).
Private pages share one short-lived capability per page/scope (capped at 600 s;
a page left open longer needs a reload), and reference payloads are opaque `{}`.
The media service initializes its current schema itself at startup (current
schema DDL with `IF NOT EXISTS`); schema details live in
[web-deploy-env/docs/media-server.md](web-deploy-env/docs/media-server.md).
If a breaking schema change makes existing data unsupported, wipe `data/media`
or restore a backup created in the current shape. See
[Media in the Admin Panel](docs/features/media-admin.md).

### Deployment

The application runs as the `app` service alongside `media`, `auth`, `speech`, `message`, `caddy`, and `tunnel`, plus the one-shot `seed` job run by `deploy.sh`, all managed by the `web-deploy-env` toolkit. The message service is backend-only (no Caddy route and no browser client) and stores only bounded opaque envelopes; E2EE content is encrypted/decrypted in the browser with self-custodied keys, managed content uses the app-only `MESSAGE_CONTENT_KEY`, and the parent app provides `/messages`, `/admin/messages`, `/admin/messages/moderation`, and `/admin/users` messaging controls through server-side clients with app-owned label/cap/crypto/broadcast state in SQLite and message-service-owned block-word list, manual warnings, messaging bans, and directory aggregates. Breaking message and auth contract changes require a destructive message + auth data reset and cleanup of all `auth_sub`-keyed app rows before redeploy; see [auth initialization](docs/architecture/auth-initialization.md) and [Messages](docs/features/messages.md), [web-deploy-env/docs/message-server.md](web-deploy-env/docs/message-server.md), and [web-deploy-env/README.md](web-deploy-env/README.md) for the contract, schema, configuration, reset, architecture, networks, and hardening. Host verification of the deployed stack remains operator-run; see [web-deploy-env/docs/message-server.md](web-deploy-env/docs/message-server.md#host-verification) for the message reset/verification checklist and the service docs for their host checks.

Each project directory is one deployment; `./deploy.sh` derives and persists a deployment-scoped name so one host can run several deployments without collisions. See [Deployment identity](web-deploy-env/docs/deployment-identity.md) for the naming, assumptions, and isolation rules, and [Multiple deployments on one host](web-deploy-env/docs/host-multi-deployment.md) for the procedure.

### Remote Dev Shell (Optional)

`agent-dev-env` also ships an opt-in browser terminal into a dedicated
development container, independent of VS Code and separate from this
deployment. It is never started by `setup.sh`, `deploy.sh`, or `down.sh`.

```bash
./setup.sh
./remote-dev.sh init
$EDITOR .env.remote-dev   # set REMOTE_DEV_DOMAIN, tunnel token, username, password
./remote-dev.sh up
```

Use `rdev.<your-domain>` and point a Cloudflare Tunnel at `http://caddy:80`.
The signed-in account gets a full shell as `developer` in a container that
mounts the live project root, so read the trust model and security notes in
[`agent-dev-env/remote-dev/README.md`](agent-dev-env/remote-dev/README.md)
before enabling it on a host with production secrets. The design record is in
[`agent-dev-env/remote-dev/docs/architecture.md`](agent-dev-env/remote-dev/docs/architecture.md).

---

## Customizing for Production

This starter is designed to be forked. To make it your own:

1. **Replace the app** — Edit `src/` with your application code.
2. **Configure the deployment** — Set `DOMAIN` and `TUNNEL_TOKEN` in `.env`; set the first-admin credentials in `.env.seed`. See [Configuration Architecture](docs/architecture/configuration.md).
3. **Secure auth** — Set `ADMIN_PASSWORD` in `.env.seed`; the one-shot seed job reconciles that account after the present backend services are healthy, and the long-running app never loads `.env.seed`. See [auth initialization](docs/architecture/auth-initialization.md).
4. **Create a Cloudflare tunnel** — Point it to `http://caddy:80`.
5. **Deploy** — Run `./deploy.sh` on your host machine.

See the deployment checklist in [web-deploy-env/README.md](web-deploy-env/README.md#deployment-checklist).

---

## Maintenance

### Dependency Updates

Use the shared [`update-dependencies`](agent-dev-env/skills/update-dependencies/SKILL.md)
workflow for audits and updates; it owns the approval gates, report format,
multi-repository commit/push order, and report-only treatment of external data
artifacts. This section records parent-specific cadence, owners, and verification
commands; version values stay in the owning files.

| Pin class | Authoritative owner(s) | Mirrors / references |
|---|---|---|
| npm code/dev dependencies | `package.json`, `package-lock.json` | `README.md`; `AGENTS.md`; `docs/architecture/node-runtime.md` references (TypeScript pin and ESLint-chain constraint) |
| Node host/CI pin | `.nvmrc`; `package.json` `engines.node` and `@types/node`; `.npmrc` (`engine-strict` guard); `web-deploy-env/Dockerfile.ts-base` (container pin; see the web-deploy map) | `scripts/check-node-version.mjs` (`npm run check:node`) verifies pin agreement; `.github/workflows/*.yml` read `.nvmrc`; `README.md`, `AGENTS.md`, `docs/architecture/node-runtime.md`, `docs/architecture/overview.md`, and `docs/architecture/project-structure.md` references |
| Parent CI workflows/actions | `.github/workflows/ci.yml`, `.github/workflows/remote-dev.yml` | Workflows consume `.nvmrc` and `agent-dev-env/remote-dev/go.mod`; action versions stay in the workflow files |
| Submodule gitlinks | `agent-dev-env`, `web-deploy-env` | Submodule READMEs hold their owner maps; parent records one combined `chore(submodules)` commit at the end of a dependency run |

Project-specific cadence: apply security advisories immediately; refresh patch/minor
updates monthly; evaluate majors quarterly or when required by a security fix,
following the shared workflow's approval gates. After a parent dependency update,
run `npm run check:node`, `npm run lint`, `npm run typecheck`,
`npm run typecheck:test`, `npm test`, `npm run build`,
`npm run build:seed && npm run test:seed`, `npm audit --omit=dev`, and
`npm run test:e2e` when UI behavior is affected. When shell scripts change, run
`shellcheck -x` (provided by the devcontainer; enforced in the toolkit CI).

TypeScript is exact-pinned in `package.json`; the installed `eslint-config-next` /
`typescript-eslint` chain requires `<6.1.0`, and TypeScript 7.0 has no compiler API
for ESLint. Revisit TypeScript 7 when the lint chain and compiler API support it;
do not add a side-by-side alias first. See
[`docs/architecture/node-runtime.md`](docs/architecture/node-runtime.md).

### Submodule Updates

`agent-dev-env` and `web-deploy-env` are the source of truth for their own work:

```bash
git submodule update --remote agent-dev-env web-deploy-env
./web-deploy-env/scripts/setup-host.sh     # host only
./agent-dev-env/scripts/setup-host.sh      # host only
./web-deploy-env/scripts/bootstrap.sh --force  # rebuild the shared base images
./agent-dev-env/scripts/bootstrap.sh --force
```

Local toolkit images are `:latest` only; there is no image version tag or
release process. Pulling an update is manual: review the changes and run the
bootstraps with `--force` so Dockerfile changes are applied.

Review each submodule's `TODO.md` for outstanding items. Toolkit changes are made and committed in the submodule's own repository first; the parent then records the new SHA. The parent never patches submodule files in place or depends on uncommitted submodule edits. The authoritative task tracking for submodule work lives in `agent-dev-env/TODO.md` and `web-deploy-env/TODO.md`.

A submodule directory that contains only `.git` is a failed checkout, not an initialized submodule. `setup.sh` detects it, retries the update, and stops with an error if the pinned commit is unavailable from the remote instead of bootstrapping an empty checkout.

### Deploy Smoke Checklist

Reference: [web-deploy-env/docs/deploy-script.md](web-deploy-env/docs/deploy-script.md) and [web-deploy-env/docs/backup-restore.md](web-deploy-env/docs/backup-restore.md).

1. `./deploy.sh` completes and the services (including `app`, `media`, `auth`, `speech`, `message`, and `caddy`) report healthy.
2. The internal `/api/health` probe exits 0 (`docker compose exec app node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`); public `/healthz` and `/api/health` return 404.
3. The public site loads over the Cloudflare tunnel with expected security headers.
4. Run `./backup.sh` and confirm the checksum/restore drill still passes.

---

## Design Philosophy

This project separates concerns across three layers:

- **`web-starter-app`** — Owns the application code, business logic, and database schema.
- **`agent-dev-env`** — Owns the development environment and reusable agent capabilities.
- **`web-deploy-env`** — Owns the deployment infrastructure and operational runbooks.

Improvements to the toolkits propagate to all downstream projects via `git submodule update --remote`. Toolkit fixes are committed in the owning submodule repository first, then the parent records the new SHA; the parent does not patch submodule files in place. The parent customizes through `rules/`, `AGENTS.md`, and its own `package.json`.

---

## Documentation

- [docs/architecture/](docs/architecture/) — Architecture decision records and design docs
- [docs/features/](docs/features/) — Feature specifications, including [Messages](docs/features/messages.md)
- [agent-dev-env/README.md](agent-dev-env/README.md) — Development toolkit reference
- [web-deploy-env/docs/](web-deploy-env/docs/) — Deployment guides and runbooks
