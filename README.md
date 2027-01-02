# Web Starter App

A production-ready Vue 3 + Vite SPA starter backed by an app-owned Go HTTP
server, demonstrating the integration of two infrastructure toolkits as Git
submodules:

- **[`agent-dev-env`](agent-dev-env/)** — Agentic development environment (Dev Container, skills, shared rules)
- **[`web-deploy-env`](web-deploy-env/)** — Deployment infrastructure (Docker, Caddy, Cloudflare Tunnel, shared Go services)

Designed to be forked. The starter gives you a working Vue 3 SPA with an admin
dashboard, Go/PostgreSQL BFF, authentication, media/speech/messages integration,
and a complete Docker Compose deployment pipeline (plus an opt-in K3s + Helm
fleet path for multiple home hosts) with no Node runtime in production.

---

## What You Get

| Layer              | Technology                                                                                                                                                                                                 | Provided By                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Application UI** | Vue 3 + Vite SPA with Vue Router and Pinia, strict TypeScript via the bridge alias, Oxlint/Oxfmt (pins owned by `package.json`/`package-lock.json`; see [Node runtime](docs/architecture/node-runtime.md)) | Parent project                           |
| **App server**     | Go `server/`, stdlib HTTP, PostgreSQL via `pgx/v5`; Go pin owned by `server/go.mod`                                                                                                                        | Parent project                           |
| **Build/runtime**  | Node.js for build/dev only; Go runtime image with Caddy static image in production (pins owned by `.nvmrc`, package manifests, and toolkit bases)                                                          | Parent pins + `web-deploy-env` templates |
| **Auth**           | Shared auth service (accounts, password login, opaque sessions, JWKS access tokens); app owns roles                                                                                                        | `web-deploy-env` + parent Go server      |
| **Media**          | Shared media service (uploads, derivatives, public/private delivery, tags, capabilities)                                                                                                                   | `web-deploy-env` + parent Go server/UI   |
| **Speech**         | Shared speech service (streaming STT, phrase matching, ASR interrupt, TTS); capability-gated recognition/synthesis routes, backend-only management                                                         | `web-deploy-env` + parent Go server/UI   |
| **Messages**       | Shared message service (backend-only opaque envelope storage, groups/threads, notifications, moderation) plus Vue inbox/outbox/threads/settings E2EE/managed/plaintext flows and admin panels              | `web-deploy-env` + parent Go server/UI   |
| **Development**    | Dev Container, agent skills                                                                                                                                                                                | `agent-dev-env`                          |
| **Testing**        | Vitest + Vue Test Utils (unit/component), Playwright (E2E), Go `testing`                                                                                                                                   | Parent project                           |
| **Deployment**     | Docker Compose (primary), opt-in K3s + Helm fleet path, Caddy, Cloudflare Tunnel, PostgreSQL backup/restore                                                                                                | `web-deploy-env`                         |

---

## Directory Structure

See [docs/architecture/project-structure.md](docs/architecture/project-structure.md)
for the directory tree. That document is the single source of truth for the
parent layout; the deployment contract is owned by
[`web-deploy-env/docs/app-service-contract.md`](web-deploy-env/docs/app-service-contract.md)
and [`web-deploy-env/docs/lifecycle-scripts.md`](web-deploy-env/docs/lifecycle-scripts.md).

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
#    templates plus the parent example guidance for .env.app/.env.seed, with
#    required values left empty and optional values commented.
./setup.sh

# 3. Configure the deployment and app env values:
#    - set DOMAIN and TUNNEL_TOKEN in .env; bootstrap generates the app-only
#      MESSAGE_CONTENT_KEY (64 lowercase hex) there exactly once
#    - set ADMIN_USERNAME and ADMIN_PASSWORD in .env.seed (new files include the
#      parent .env.seed.example guidance and empty required keys; existing env
#      files are never overwritten)
#    - optional app values from .env.example are included in a new .env.app;
#      for an existing .env.app append any needed optional value manually (do
#      not copy over it; never copy MESSAGE_CONTENT_KEY there)
$EDITOR .env .env.seed

# 4. Open in VS Code → Reopen in Dev Container
# 5. Install project dependencies inside the devcontainer
npm ci
# 6. Start developing (separate best-effort seed child creates the first admin
#    from .env.seed + dev defaults; production uses the one-shot seed service)
npm run dev
```

`./setup.sh` accepts `--force` (reapply configs without overwriting env
files), `--deploy-only` (skip `agent-dev-env` initialization and setup on
Compose deployment-only hosts), `--k3s [--values FILE] [--stage
setup-host|bootstrap|all]` (deploy-only K3s fleet stages; skips `agent-dev-env`
entirely), `--k3s --fleet <fleet args...>` (thin delegation to the WDE fleet
commander; dry-run/local validation by default, `--execute` required to act;
requires the `web-deploy-env` checkout to already be present and executable,
does not initialize submodules or run the parent env append, and rejects
`--check`/`--deploy-only`), and `--check` (verify every selected stage script
is present and executable without changing state). Lifecycle ownership,
including the `--deploy-only`/`--k3s` stage contract, is in
[`web-deploy-env/docs/lifecycle-scripts.md`](web-deploy-env/docs/lifecycle-scripts.md).

<details>
<summary>Advanced: run the toolkit scripts manually</summary>

```bash
# web-deploy-env first: its base images feed the devcontainer and app build.
./web-deploy-env/scripts/setup-host.sh
./web-deploy-env/scripts/bootstrap.sh
./agent-dev-env/scripts/setup-host.sh
./agent-dev-env/scripts/bootstrap.sh
```

`setup-host.sh` runs directly from each toolkit path because bootstrap has not
created the project-root utility links yet; `deploy.sh`, `down.sh`, `backup.sh`,
`restore.sh`, and optional `remote-dev.sh` are linked into the project root.

</details>

---

## Development

### Quick Start

Host-only npm commands require the Node version pinned in `.nvmrc`; `npm ci`
fails on the wrong major because `engines.node` is enforced by `.npmrc`. Run
`npm run check:node` to verify the host, CI, and container pins agree, and
`npm run check:toolchain` to verify the Vue/Vite/TS7/Oxc and Go/Caddy pins.

```bash
npm ci             # install locked dependencies inside the devcontainer
npm run dev        # Vite + Go app server + backends (dev ports are shell overrides)
npm test           # Vitest unit/component tests
npm run test:server # Go tests with race detector
npm run test:e2e   # Playwright headless E2E tests (isolated .cache/e2e stack)
```

Local development and browser E2E run as native processes inside the
devcontainer and do not require host Docker; host setup, deployment, backup,
and restore remain host-only commands. The shared development base included by
the devcontainer provides Node, Go, native build/runtime libraries, PostgreSQL
17 server and client tools, and pinned Helm, `yq`, Docker CLI, and Compose
plugin tools. It has no Docker daemon or host socket: image builds, deployment
lifecycle scripts, and daemon-required checks remain host/CI-only.

Both `npm run dev` and `npm run test:e2e` run through the same rootless local
PostgreSQL helper (`scripts/local-postgres.mjs`) and shared stack runner
(`scripts/local-stack.mjs`) with separate `dev` and `e2e` profiles:

- `npm run dev` starts or reuses a persistent local PostgreSQL 17 cluster under
  `.cache/local-postgres` (loopback-only, private Unix socket, mode `0700`) and
  injects local-only DSNs for the active services. Roles and logical databases
  are provisioned through the shared `compose_state.py emit-initdb` +
  `web-deploy-env/docker/initdb/01-provision.sh` owners; local credentials are
  independent of Compose/operator `.env` secrets. Explicit DSNs remain
  available only for manually running an individual service outside the dev
  runner.
- `npm run test:e2e` starts a disposable local PostgreSQL 17 cluster under
  `.cache/e2e/postgres` on the dedicated `E2E_POSTGRES_PORT`, provisions
  per-run random credentials and fresh `e2e_*` logical databases, stops and
  removes the cluster on exit/signals, and never reuses operator `.env`
  database credentials. There is no external host-database admin URL contract.

`npm run dev` builds and starts the Go `app-server` and the shared media, auth,
and message servers when their `go.mod` files are present (the Go toolchain
must be on `PATH`; `npm run media:dev`, `npm run auth:dev`, and
`npm run message:dev` start only that service, and `npm run dev:app` starts the
app server + Vite only). Local port defaults are owned by
`scripts/dev-defaults.mjs`; the local PostgreSQL port is reserved separately
from E2E. In `all` mode the backends start and are health-waited before the
app server and Vite; after the app health check, a separate `app-server seed
--best-effort` child loads `.env.seed` plus dev defaults and logs per-stage
warnings without blocking startup. `app-server serve` receives only `.env.app`
values, app-owned shell overrides, and explicit local wiring; it never receives
seed credentials or another service's env. Local media state targets
`data/media/data` (durable) and `data/media/tmp` (scratch), and local auth keys
live in `data/auth-keys` and are provisioned once through the auth `keys
provision`/`finalize` CLI when `keys.json` is absent. Local dev defaults
`PUBLIC_ORIGIN` to `http://localhost:<APP_VITE_PORT>` on loopback, resolves the
app-only `MESSAGE_CONTENT_KEY` from the shell or `.env` (stripped from
media/auth/message/seed/Vite children; when absent it is omitted so
managed/plaintext server operations fail closed), and runs message with SMTP
disabled unless `.env.message` configures it. Speech is not started or proxied
in local dev, and the `dev` profile starts no fake fixtures.

A second dev checkout (clone or `git worktree`) runs alongside this one by
setting loopback ports in its own shell (each directory has its own `.env*`,
`data/`, `.cache/local-postgres`, and `node_modules`):

```bash
APP_VITE_PORT=3100 APP_SERVER_PORT=3101 MEDIA_PORT=8181 AUTH_PORT=8182 MESSAGE_PORT=8184 npm run dev
```

`scripts/dev.mjs` and `scripts/e2e-dev.mjs` are thin entrypoints around the
shared runner; `scripts/run-e2e.mjs` remains the Playwright wrapper owning
pre-Playwright preparation and cleanup. `npm run test:e2e` starts its own
disposable stack instead of attaching to the developer server: it prepares a
disposable local PostgreSQL cluster and fresh per-run `e2e_*` databases, builds
the Go app server and shared Go services into `.cache/e2e/bin`, starts fake
SMTP and fake speech fixtures, provisions isolated auth keys/data under
`.cache/e2e`, runs strict `app-server seed`, starts the app server on
`E2E_SERVER_PORT`, and starts Vite on `E2E_PORT` with `/api` proxying to the
app server and `/media` proxying to the E2E media service. All file state
(PostgreSQL, data/media, auth keys, Vite cache, binaries) stays under
`.cache/e2e`; it never reads or deletes `data/`. Stale disposable state is
cleaned on start, exit, and signals.

`npm run test:e2e` uses fixed non-default ports owned by `scripts/ports.mjs`
(`E2E_PORT`, `E2E_SERVER_PORT`, `E2E_MEDIA_PORT`, `E2E_AUTH_PORT`,
`E2E_SPEECH_PORT`, `E2E_MESSAGE_PORT`, `E2E_SMTP_PORT`,
`E2E_SMTP_HTTP_PORT`, `E2E_POSTGRES_PORT`), refuses developer default ports
and PostgreSQL's system default port, and refuses to start when one is
occupied. Two E2E runs in one workspace are also blocked by a PID lock; set the
`E2E_*` port variables in a second checkout only when the other run has
finished.

The E2E wrapper loads `.env` + `.env.app` + `.env.seed` with shell precedence,
including `ADMIN_USERNAME`/`ADMIN_PASSWORD`. It uses the documented dev defaults
(`admin`/`admin-password`) only when both are absent; a partial pair fails with
an actionable message. The wrapper generates per-run `AUTH_API_TOKEN`,
`MEDIA_API_TOKEN`, `SPEECH_API_TOKEN`, `MESSAGE_API_TOKEN`,
`MESSAGE_CURSOR_KEY`, and app-only `MESSAGE_CONTENT_KEY` values, and the E2E
profile runs message with `PUBLIC_ORIGIN=http://127.0.0.1:${E2E_PORT}` and
SMTP pointed at the fake sink.
The serial message suite covers signed-out and route-gate checks, plaintext and
managed flows, E2EE identity/recovery/group setup/two-phase
send/decrypt/restore, P21 reset, admin read-only three-way visibility and
sender-only retry, notification preferences/mutes and metadata-only email, P19
first-reply threads/flat replies and board-style plaintext groups, broadcast
auto-runner, block-word filtering, manual warnings and messaging bans
independent of account bans, moderation directory behavior, cursor pagination
recovery, and the auth wipe helper. Chromium is cached under
`.cache/ms-playwright`; `npm run e2e:install` warms it without running the
suite.

`npm run dev` already invokes the same seed binary in best-effort mode as its
separate seed child. To exercise an explicit strict seed path against an
operator-provided local PostgreSQL database, start auth, media, and message
first, load the same env, set an explicit `DATABASE_URL`/service URLs pointed
at loopback, then run:

```bash
set -a; . ./.env; . ./.env.app; . ./.env.seed; set +a
# Uses the local defaults from scripts/dev-defaults.mjs; substitute any shell
# overrides you started the service processes with.
export APP_SERVER_PORT="3001"
export AUTH_SERVICE_URL="http://127.0.0.1:8082"
export MEDIA_SERVICE_URL="http://127.0.0.1:8081"
export MESSAGE_SERVICE_URL="http://127.0.0.1:8084"
npm run seed
```

The command exits nonzero on failure; missing `ADMIN_PASSWORD` skips only
account reconciliation, while a missing `ADMIN_USERNAME` fails closed. Optional
media/message/speech contracts (and their URLs) are absent/unconfigured when
their URL is empty/unset — for example speech contract seeding skips and logs
when `SPEECH_SERVICE_URL` is unset — while required `AUTH_SERVICE_URL` fails at
config when empty. The Docker path always runs the standardized one-shot seed
through the Compose `seed` service (`/app/seed`) during `./deploy.sh`; direct
Compose seed invocation is not a supported path.

### Configuration

Configuration is split by ownership across `.env`, `.env.app`, `.env.seed`,
`.env.media`, `.env.auth`, `.env.speech`, `.env.message`, and `.env.remote-dev`.
PostgreSQL passwords/DSNs are generated and owned by toolkit bootstrap in
`.env`; services consume `DATABASE_URL` plus optional pool/timing bounds.
Host state lives in `data/postgres` (host-owned mode `0700`), `data/media`
(`data/` durable, `tmp/` scratch, excluded from backups and cleared on
schema/protocol cutover or restore), and `data/auth-keys` (mode `0700`,
read-only in containers). Shared deployment policy lives in `.env` for both Compose and K3s: `DOMAIN`,
backup retention/period (`BACKUP_PERIOD` `Nh`/`Nd` or `off`, default `24h`,
`BACKUP_RETENTION_DAYS=7`, `BACKUP_MAX_BYTES=107374182400`, no retention-count
key), and generated service tokens/DSNs. Backups are data-only (active
PostgreSQL logical DBs, selected media `data/`, and auth keys); the shared OCI
registry is never backed up or restored, and restore is same-mode only.
The `.env*.example` files are the authoritative key lists (required active
values ship empty; optional/generated secrets and DSNs ship commented with
explicit generation commands; service-only runtime bounds live in each service
template);
[Configuration Architecture](docs/architecture/configuration.md) owns the
ownership model, precedence, and the media upload-cap behavior. Production and
Compose use `APP_SERVER_PORT`; local dev uses `APP_VITE_PORT` and
`APP_SERVER_PORT` shell overrides around dev-runner defaults (for example
`APP_VITE_PORT=3100 APP_SERVER_PORT=3101 ... npm run dev`).
App-server logging is documented in
[App Server Logging](docs/architecture/logging.md).
New `.env.app` and `.env.seed` files include the parent example guidance from
`.env.example` and `.env.seed.example`; existing env files are never
overwritten. `setup.sh` only appends missing active parent keys additively to
existing `.env.app`/`.env.seed` files.
Lifecycle scripts and Compose do not preflight consumer-owned configuration;
each consuming process validates its own values, while `deploy.sh` checks only
that `DOMAIN` is non-empty to derive deployment identity.

Validate the contract before deploying:

```bash
npm run config:check
npm run config:check -- --allow-incomplete   # fresh checkout with empty required values
```

### Key Commands

| Command                                        | Purpose                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                  | Start backends, Go app server, seed child, and Vite dev server                                                                |
| `npm run dev:app`                              | Start Go app server + Vite only                                                                                               |
| `npm run build`                                | Production Vite build (`dist/`)                                                                                               |
| `npm run preview`                              | Preview the built Vite app with `/api` and `/media` proxy                                                                     |
| `npm run seed`                                 | Run the Go one-shot seed (`go -C server run ./cmd/app-server seed`)                                                           |
| `npm run test:server`                          | Run Go tests with the race detector                                                                                           |
| `npm run build:server`                         | Build all Go packages under `server/`                                                                                         |
| `npm test`                                     | Run Vitest unit/component tests                                                                                               |
| `npm run test:e2e`                             | Run Playwright E2E tests (isolated `.cache/e2e` stack)                                                                        |
| `npm run e2e:install`                          | Install the cached Chromium build without running E2E                                                                         |
| `npm run typecheck`                            | Vue/TypeScript strict check (browser app)                                                                                     |
| `npm run typecheck:test`                       | Type-check tests and E2E helpers                                                                                              |
| `npm run typecheck:node`                       | Type-check Vite/Vitest/Playwright configs                                                                                     |
| `npm run lint` / `npm run lint:fix`            | Oxlint type-aware lint / autofix                                                                                              |
| `npm run format` / `npm run format:check`      | Oxfmt format / check                                                                                                          |
| `npm run check:layout` / `npm run test:layout` | Layout convention check / its tests                                                                                           |
| `npm run check:node`                           | Verify `.nvmrc`, `engines`, `.npmrc`, `@types/node`, ts-base pin, running Node                                                |
| `npm run check:toolchain`                      | Verify package/lock/Vite/Vue/TS7/Oxc, Dockerfile selection, Go, Caddy, and Node pin agreement                                 |
| `npm run config:check`                         | Validate env-file contracts, Compose interpolation, source readers, and parser agreement                                      |
| `./deploy.sh`                                  | Validate `.state/compose`, derive identity, build/start active services, always run standardized seed, reconcile backup timer |
| `./down.sh`                                    | Stop active services for this deployment (data/backups/timer retained)                                                        |
| `./backup.sh`                                  | Online data-only backup of active PostgreSQL DBs, selected media `data/`, and auth keys                                       |
| `./restore.sh`                                 | Offline data-only same-shape restore (target stopped, explicit manifest/ID, no start/seed)                                    |

---

## Architecture

### Application

A Vue 3 + Vite SPA (`client/`, source in `client/src/`) and an app-owned Go server
(`server/`). The SPA owns its Vite/Vitest/TypeScript configuration under `client/`
while the root `package.json` retains cross-cutting tooling and Go/test commands.
The SPA uses a centralized router guard, feature modules under `client/src/features/`,
setup Pinia stores, and `client/src/api/client.ts` as the sole browser fetch/envelope
boundary. The Go server is the edge-facing BFF: it mediates the
`__Host-app_session` cookie against the shared auth service, enforces
same-origin and role checks, owns the app PostgreSQL database, calls backend
services with service tokens, mints capabilities, performs managed/plaintext
message crypto, and provides the `app-server seed` command. See
[overview.md](docs/architecture/overview.md), [authentication.md](docs/features/authentication.md),
and [api-parity-inventory.md](docs/architecture/api-parity-inventory.md).

### Media

The app uses the shared media service through server-side manifest reads and
strict runtime validation. Vue components render responsive `<picture>`/video/
audio elements from plan-derived manifests; originals are never primary UI
playback and slow derivatives poll through a bounded composable that pauses
during playback. Private pages share short-lived capabilities minted by the Go
server (capped at 600 s); public pages use public URLs. The media service
initializes its current schema itself at startup; see
[Media in the Admin Panel](docs/features/media-admin.md) and
[web-deploy-env/docs/media-server.md](web-deploy-env/docs/media-server.md).

### Deployment

The application runs as the `app` service (Go app server) alongside core
`auth`, `caddy` (Caddy with baked SPA assets), `tunnel`, `postgres`, and the
standardized one-shot `seed` service run by `deploy.sh`, all managed by the
`web-deploy-env` toolkit. Optional `media`, `message`, and `speech` services are
selected by the parent composition; this starter selects all three, while an
empty optional selection is a supported core-only deployment. Root `Dockerfile` is a symlink to
`web-deploy-env/templates/Dockerfile.vite-go`; production `prod` and `caddy`
images contain no Node runtime. The parent route policy is committed in
`Caddyfile.app`; shared edge routes and security headers live in the toolkit
`Caddyfile`. The message service is backend-only (no Caddy route and no browser
client) and stores only bounded opaque envelopes. Breaking message/auth
contract changes require a destructive message + auth data reset and cleanup of
all `auth_sub`-keyed app rows before redeploy; see
[auth initialization](docs/architecture/auth-initialization.md),
[Messages](docs/features/messages.md),
[web-deploy-env/docs/message-server.md](web-deploy-env/docs/message-server.md),
and [web-deploy-env/README.md](web-deploy-env/README.md).

Each project directory is one deployment; Compose and K3s share one identity
formula from the physical project-directory basename and effective `.env DOMAIN`.
Compose `./deploy.sh` derives/persists `DEPLOYMENT_NAME` and reconciles the
per-deployment host backup timer; see
[Deployment identity](web-deploy-env/docs/deployment-identity.md) and
[Multiple deployments on one host](web-deploy-env/docs/host-multi-deployment.md).
For an opt-in multi-host home fleet (N >= 3 Linux servers), K3s support is
declared solely by the canonical `<project-root>/k3s-values.yaml` (this starter
symlinks `web-deploy-env/deploy/k3s/values/starter-values.yaml`) and the toolkit
adds a K3s + Helm lifecycle (`web-deploy-env/scripts/k3s/{setup-host,bootstrap,deploy,down,backup,restore}.sh`)
with PostgreSQL PGO/pgBackRest, host NFS backup and media exports, a pinned
framework-hosted OCI registry, per-deployment host backup timers, and pinned
auth-key helper Jobs. K3s lifecycle requires the mandatory `yq` prerequisite
whose version is owned by `web-deploy-env/docker/Dockerfile.dev-base`;
Compose-only projects never need Helm or `yq`. See
[K3s fleet](web-deploy-env/docs/k3s-fleet.md) and the split validators
`scripts/validators/{compose-deploy,k3s-parity,deploy-contract}.sh`. K3s hosts are deploy-only:
`./setup.sh --k3s --values FILE --stage setup-host` runs per host and
`--stage bootstrap`/`all` after nodes join, without initializing
`agent-dev-env`. The optional full-lifecycle fleet commander runs the same
host-local stages from one commander host over strict SSH or explicit local
transport:

```bash
cp web-deploy-env/deploy/k3s/.env.k3s-fleet.example .env.k3s-fleet
chmod 600 .env.k3s-fleet   # fill profile; gitignored
./setup.sh --k3s --fleet --values FILE --stage all          # local-validation dry-run plan
./setup.sh --k3s --fleet --values FILE --stage all --execute
```

It covers `all`, `setup-host`, `bootstrap`, `auth-keys-provision|rotate|prune|emergency-rotate`,
`deploy`, `schema-reset`, `backup`, `down`, and `restore`; dry-run is the
default and makes no SSH/token/stage/lock changes. The published commander
usage, safety guards, bounded idempotency contract, and breaking-change notes
are in [`web-deploy-env/docs/k3s-fleet.md`](web-deploy-env/docs/k3s-fleet.md);
the tracked profile template is
[`web-deploy-env/deploy/k3s/.env.k3s-fleet.example`](web-deploy-env/deploy/k3s/.env.k3s-fleet.example).
Single-server Docker Compose remains the primary default.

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

1. **Replace the app** — Edit `client/src/` (Vue UI) and `server/` (Go BFF/store). SPA Vite/Vitest/TypeScript configs live in `client/`.
2. **Configure the deployment** — Set `DOMAIN` and `TUNNEL_TOKEN` in `.env`; set the first-admin credentials in `.env.seed`. See [Configuration Architecture](docs/architecture/configuration.md). `DOMAIN` is shared by Compose and K3s; backup policy (`BACKUP_PERIOD`, `BACKUP_RETENTION_DAYS`, `BACKUP_MAX_BYTES`) also lives in `.env` for both modes.
3. **Secure auth** — Set `ADMIN_PASSWORD` in `.env.seed`; the standardized one-shot seed job always reconciles that account after active backend services are healthy, and the long-running app never loads `.env.seed`. See [auth initialization](docs/architecture/auth-initialization.md).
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

| Pin class                   | Authoritative owner(s)                                                                                                                                                             | Mirrors / references                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| npm code/dev dependencies   | `package.json`, `package-lock.json`                                                                                                                                                | `scripts/check-toolchain-pins.mjs`; `README.md`, `AGENTS.md`, and `docs/architecture/node-runtime.md` route to these owners                            |
| Node host/CI pin            | `.nvmrc`; `package.json` `engines.node` and `@types/node`; `.npmrc` (`engine-strict`); `web-deploy-env/docker/Dockerfile.ts-base`                                                  | `scripts/check-node-version.mjs` verifies pin agreement; CI reads `.nvmrc`                                                                             |
| Go app/server pins          | `web-deploy-env/docker/Dockerfile.go-build` (`GO_VERSION`); derived `server/go.mod`, toolkit Dockerfile templates/build args (`GO_BUILD_IMAGE`, `TS_BUILD_IMAGE`), and CI Go setup | `scripts/check-toolchain-pins.mjs` delegates to `web-deploy-env/scripts/validators/image-lineage.sh` for lineage and derived-declaration checks        |
| Caddy and base images       | `web-deploy-env/docker/Dockerfile.ts-base` (Node), `Dockerfile.go-base` (Debian runtime), and `web-deploy-env/deploy/service-catalog.json` (external service/base image refs)      | `scripts/check-toolchain-pins.mjs` delegates to `web-deploy-env/scripts/validators/image-lineage.sh`; derived template/Compose refs are checked copies |
| Parent CI workflows/actions | `.github/workflows/ci.yml`, `.github/workflows/remote-dev.yml`                                                                                                                     | Workflows consume `.nvmrc` and `agent-dev-env/remote-dev/go.mod`; action versions stay in workflow files                                               |
| Submodule gitlinks          | `agent-dev-env`, `web-deploy-env`                                                                                                                                                  | Submodule READMEs hold their owner maps; parent records one combined `chore(submodules)` commit at the end of a dependency run                         |

Project-specific cadence: apply security advisories immediately; refresh
patch/minor updates monthly; evaluate majors quarterly or when required by a
security fix, following the shared workflow’s approval gates. After a parent
dependency update, run:

```bash
npm run check:node
npm run check:toolchain
npm run config:check -- --allow-incomplete
npm run test:layout
npm run check:layout
npm run lint
npm run typecheck
npm run typecheck:test
npm run typecheck:node
npm run format:check
npm test
npm run build
cd server && test -z "$(gofmt -l .)" && go vet ./... && go test -race ./... && go build ./...
npm audit --omit=dev
npm run test:e2e   # when UI behavior is affected
```

When shell scripts change, run `shellcheck -x` on them (enforced in parent CI
and available in the devcontainer).

The TypeScript package is the npm `typescript-native-bridge` alias with `tsrs`
for Oxlint type-aware checks (exact pins are owned by `package.json` and
`package-lock.json`); `vue-tsc` uses the bridge compiler API while the TS native
checker type-checks `.vue` files. Do not add an alternate compiler or linter
toolchain. See
[`docs/architecture/node-runtime.md`](docs/architecture/node-runtime.md).

### Submodule Updates

`agent-dev-env` and `web-deploy-env` are the source of truth for their own work:

```bash
git submodule update --remote agent-dev-env web-deploy-env
./web-deploy-env/scripts/setup-host.sh     # host only
./agent-dev-env/scripts/setup-host.sh      # host only
./web-deploy-env/scripts/bootstrap.sh --force  # rebuild shared base images
./agent-dev-env/scripts/bootstrap.sh --force
```

Local toolkit images are `:latest` only; there is no image version tag or
release process. Pulling an update is manual: review the changes and run the
bootstraps with `--force` so Dockerfile changes are applied.

Review each submodule’s own `README.md` and `docs/` for its contracts and
outstanding work. Toolkit changes are made and committed in the submodule’s own
repository first; the parent then records the new SHA. The parent never patches
submodule files in place or depends on uncommitted submodule edits.

A submodule directory that contains only `.git` is a failed checkout, not an
initialized submodule. `setup.sh` detects it, retries the update, and stops with
an error if the pinned commit is unavailable from the remote instead of
bootstrapping an empty checkout.

### Deploy Smoke Checklist

Reference: [web-deploy-env/docs/deploy-script.md](web-deploy-env/docs/deploy-script.md)
and [web-deploy-env/docs/backup-restore.md](web-deploy-env/docs/backup-restore.md).

1. `./deploy.sh` completes and services (`postgres`, `app`, `media`, `auth`,
   `speech`, `message`, `caddy`) report healthy.
2. The internal health probe exits 0 (`docker compose exec app /app/healthcheck`);
   public `/healthz` and `/api/health` return 404.
3. The public site loads over the Cloudflare tunnel with expected security
   headers, and missing `/assets/*` files return 404.
4. `scripts/deployment-check.sh` passes on the host (PostgreSQL health and
   current message schema, Go app health, current images, no Node in
   app/caddy, runtime hardening, SPA/cache routing, credential/token isolation,
   and host data/key directory modes).
5. Run `./backup.sh` and confirm the checksum/restore drill still passes
   (online PostgreSQL dump, media `data/` excluding scratch `tmp/`, and auth-key
   archive; K3s uses pgBackRest/media holds/timer off-cluster copies).

---

## Design Philosophy

This project separates concerns across three layers:

- **`web-starter-app`** — Owns the application code (`client/` SPA and `server/` Go module), business logic, and database schema.
- **`agent-dev-env`** — Owns the development environment and reusable agent capabilities.
- **`web-deploy-env`** — Owns the deployment infrastructure and operational runbooks.

Improvements to the toolkits propagate to downstream projects via
`git submodule update --remote`. Toolkit fixes are committed in the owning
submodule repository first, then the parent records the new SHA; the parent
does not patch submodule files in place. The parent customizes through `rules/`,
`AGENTS.md`, and its own `client/`, `server/`, and `package.json`.

---

## Documentation

- [docs/architecture/](docs/architecture/) — Architecture decision records and design docs
- [docs/features/](docs/features/) — Feature specifications
- [agent-dev-env/README.md](agent-dev-env/README.md) — Development toolkit reference
- [web-deploy-env/docs/](web-deploy-env/docs/) — Deployment guides and runbooks
