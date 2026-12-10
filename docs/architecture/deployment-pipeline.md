# Deployment Pipeline

- **Date:** 2026-06-29
- **Scope:** Build, test, and deploy workflows using the web-deploy-env toolkit

## Overview

The deployment infrastructure is sourced entirely from the `web-deploy-env` Git submodule. Templates are symlinked (default) or copied (`--copy`) at bootstrap time. Symlinks ensure that infrastructure improvements propagate to all downstream projects via a submodule update; copied templates are project-owned and do not.

Three phases comprise the full lifecycle:

1. **Bootstrap** — One-time host + image setup (submodule scripts)
2. **Build & Test** — Application compilation inside the devcontainer
3. **Deploy** — Multi-stage Docker build + container orchestration (host only)

---

## Phase 1: Bootstrap Infrastructure

The `web-deploy-env` submodule provides two scripts that prepare the host environment:

### `scripts/setup-host.sh`

Idempotent host configuration. Must run on the host (not inside the devcontainer).

| Step | Details |
|---|---|---|
| OS check | Debian/Ubuntu only |
| Verify Docker | Required for image builds and container orchestration |
| Pull pinned infrastructure images | Pre-caches the literal images declared in `web-deploy-env/templates/docker-compose.yml` (currently Caddy and cloudflared) |

### `scripts/bootstrap.sh`

Idempotent project bootstrapping. Must run on the host after `setup-host.sh`.

| Step | Details |
|---|---|---|
| Build `${IMAGE_REGISTRY:-local}/web-deploy-ts-base:latest` | App runtime base from `Dockerfile.ts-base` (Node.js 22-slim + system libs) |
| Build `${IMAGE_REGISTRY:-local}/web-deploy-go-base:latest` | Go service runtime base from `Dockerfile.go-base` (Debian slim + UID 1000) |
| Build `${IMAGE_REGISTRY:-local}/web-deploy-dev-base:latest` | Development base from `Dockerfile.dev-base` (app base + Go toolchain + native build deps) |
| Create data directories | Ensures the app's SQLite, media, and auth storage roots exist (backups are created by `backup.sh`) |
| Create env files | Copies `templates/.env*.example` to `.env`, `.env.app`, `.env.media`, and `.env.auth` when absent; required values start empty, generated secrets are filled, mode 600; existing files are never rewritten |
| Sync `Dockerfile` | Symlink (default) or copy (`--copy`) of `web-deploy-env/templates/Dockerfile.ts` |
| Sync `.dockerignore` | Symlink or copy of `web-deploy-env/templates/.dockerignore` |
| Sync `docker-compose.yml` | Symlink or copy of `web-deploy-env/templates/docker-compose.yml` |
| Sync `Caddyfile` | Symlink or copy of `web-deploy-env/templates/Caddyfile` |
| Symlink `deploy.sh` | Points to `web-deploy-env/scripts/deploy.sh` |
| Symlink `down.sh` | Points to `web-deploy-env/scripts/down.sh` |
| Symlink `backup.sh` | Points to `web-deploy-env/scripts/backup.sh` |
| Symlink `restore.sh` | Points to `web-deploy-env/scripts/restore.sh` |

### Base Image Lineage

`web-deploy-ts-base` is the app runtime base; `web-deploy-go-base` is the backend service runtime base; `web-deploy-dev-base` is the development-only superset:

```text
Deployment (runtime only)
web-deploy-ts-base (Node.js 22 + system libs)
    └── web-deploy-env/templates/Dockerfile.ts
        ├── build stage: npm ci --ignore-scripts + npm run build + optional build:seed
        └── prod stage: standalone output + public/ + dist/, runs node server.js

web-deploy-go-base (Debian slim + UID 1000, no Node, no Go toolchain)
    └── Go service images (templates/Dockerfile.go-service, media-server/Dockerfile)

Development (never deployed)
web-deploy-dev-base (FROM web-deploy-ts-base + Go toolchain + native build deps)
    └── agent-dev-env/.devcontainer/base/Dockerfile
        adds: agentic/editor tooling, @opencode/cli, Google Chrome, Playwright deps
        ▼
        agent-dev-env image (development + Playwright MCP)
```

Docker images are single-parent: the development base inherits the app base and layers the Go toolchain, so the Go runtime base stays toolchain-free. Playwright's Chromium is not baked into any image; `configure.sh` installs it from the project's `@playwright/test` after the devcontainer is created.

---

## Phase 2: Build & Test (Inside Devcontainer)

Development, compilation, and verification happen inside the devcontainer. The image provides Node.js 22, the Go toolchain and editor/agent Go tools, SQLite CLI, ShellCheck, Google Chrome, and OpenCode; the project's installed dev dependencies provide TypeScript and Playwright.

### First-Boot Initialization

Tables are auto-created on first database connection. In production, `deploy.sh` starts auth first, waits for health, then runs the app image's one-shot seed command (`dist/scripts/seed.js`, compiled from `scripts/seed.ts`) before starting the rest of the new stack. The seed reuses `src/lib/initial-admin.ts`: it creates the env-configured first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.app` when auth has no accounts, then enforces that named account (password, active state, app role). No password configured means no reconciliation and a warning; banned or soft-deleted accounts fail instead of being restored. A seed failure stops the new release and leaves any previous release running. The long-running app has `ADMIN_*` blanked by Compose. Local `npm run dev` keeps a dev-only startup fallback (`src/instrumentation.ts`). This is initialization, not migration — see `agent-dev-env/rules/seeding-standards.md`.

Directory creation for all three services remains `bootstrap.sh`'s job.

### Development Server

```bash
npm run dev        # starts Next.js (PORT, default 3000), media (MEDIA_PORT, default 8081), and auth (AUTH_PORT, default 8082) with HMR
```

The dev server supports:
- Hot module replacement — saves reflect instantly in the browser
- Error overlay — compilation and runtime errors display in-browser
- API route reloading — route handlers recompile on change

### Production Build Verification

Before deploying, verify the production build inside the devcontainer:

```bash
npm run build       # next build — compiles all routes, resolves imports
npm run build:seed  # tsc — compiles the one-shot seed command to dist/
```

The build output shows:
- Each route and its size (static vs dynamic)
- First Load JS bundle size
- Any compilation warnings or errors

The Docker build runs both commands; `dist/scripts/seed.js` is copied into the
production image for the compose `seed` service.

### Type Checking

Run TypeScript strict-mode validation independently:

```bash
npm run typecheck  # tsc --noEmit
```

This catches type errors that the Next.js build might not surface (e.g., in `.ts` files not imported by pages).

### Database Verification

Verify the database schema and the initialized admin (after the dev fallback or a seed run):

```bash
sqlite3 data/app/sqlite/dev.db ".tables"          # Should show: site_config  user_roles  verified_identities
sqlite3 data/auth/db/auth.db "SELECT username, name FROM users;"  # Should show the env-configured first admin
```

---

## Phase 3: Production Deployment (Host Only)

Deployment runs on the host machine. The `deploy.sh` script (symlinked to `web-deploy-env/scripts/deploy.sh`) enforces a devcontainer guard — it aborts with an error if `REMOTE_CONTAINERS` or `CODESPACES` is set.

Configuration ownership, precedence, and the media upload-cap scopes are in
[configuration.md](configuration.md).

### Prerequisites

| Requirement | Details |
|---|---|
| `.env` file | Created by `bootstrap.sh`; set the required `DOMAIN` and `TUNNEL_TOKEN` values (they start empty) |
| Docker | Docker Engine + Compose v2 plugin (`docker compose`) |

Example `.env` after bootstrap (both required values are empty until set):

```env
DOMAIN=
TUNNEL_TOKEN=
```

### Deploy Command

```bash
./deploy.sh
```

### Deploy Script Steps

| Step | Description |
|---|---|
| 1. Validate env vars | Checks `DOMAIN` and `TUNNEL_TOKEN` are non-empty |
| 2. Derive identity | Derives `DEPLOYMENT_NAME` and writes it to `.env` |
| 3. Detect Compose | Requires the `docker compose` v2 plugin |
| 4. Build images | Runs `docker compose build` with BuildKit inline cache (`--pull` / `--no-cache` only when requested) |
| 5. Auth + seed | Starts auth with `up -d --wait --wait-timeout 120 auth`, then runs `docker compose --profile seed run --rm seed`; failure stops the deploy |
| 6. Start services | Runs `docker compose up -d` (detached) |
| 7. Health check | Polls `docker compose ps --all` for up to 90 seconds; healthchecked services must be `healthy`, others `running` |

### Docker Compose Services

Service lifecycle commands (`build`, `up`, `logs`, `down`) are documented in the Operation section of `web-deploy-env/README.md`. `deploy.sh` wraps the build and start steps with a pinned Compose array (`-p`, `-f`, `--project-directory`, `--env-file`) and writes `DEPLOYMENT_NAME` to `.env`, so direct Compose commands work from any host shell after a deploy.

### Health Check Verification

After deployment, verify all services are healthy:

```bash
docker compose ps
# NAME                                STATUS
# <deployment>-app-1                  Up 2 minutes (healthy)
# <deployment>-media-1                Up 2 minutes (healthy)
# <deployment>-auth-1                 Up 2 minutes (healthy)
# <deployment>-caddy-1                Up 2 minutes (healthy)
# <deployment>-tunnel-1               Up 2 minutes
```

The application health endpoint is internal-only: Caddy returns 404 for
`/api/health`, and the app has no published host port. Probe it inside the app
container instead:

```bash
docker compose exec app node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# exit 0 = healthy; non-zero = unhealthy
```

---

## Multi-Stage Docker Build

### `Dockerfile`

Synced from `web-deploy-env/templates/Dockerfile.ts` (symlink by default, copy with `--copy`); that file is the authoritative build definition. Both stages use registry-relative base names (defaults live in `web-deploy-env/templates/.env.example`):

- **build** (`${IMAGE_REGISTRY}/${APP_DEV_BASE_IMAGE}`) — copies the package manifests, runs `npm ci --ignore-scripts`, copies the app, runs `npm run build`, then `npm run build:seed --if-present` so apps with a seed command emit `dist/`.
- **prod** (`${IMAGE_REGISTRY}/${APP_PROD_BASE_IMAGE}`) — copies the standalone `.next` output, static assets, and `public/`, runs as the `developer` user, and starts with `node server.js` on `PORT` (default 3000).

The final image contains no source code and no dev dependencies.

### Build Arguments

Build args are declared in `templates/Dockerfile.ts`; the registry-relative base names and their defaults live there and in `web-deploy-env/templates/.env.example`. `IMAGE_REGISTRY` prefixes both the base images and the final deployment-scoped images via Compose `image:`. Set it in `.env` (or export it) so the build args and the image tag agree:

```bash
# .env
IMAGE_REGISTRY=ghcr.io/myorg
```

```bash
./deploy.sh
```

`--build-arg IMAGE_REGISTRY=...` changes only the Dockerfile `ARG`, not the `image:` tag.

---

## Service Architecture

The deployment runs five services (`app`, `media`, `auth`, `caddy`, `tunnel`). `web-deploy-env/README.md` owns the service table, image versions, networks, and container hardening.

### Network Isolation

`web-deploy-env/README.md` owns the service topology and network isolation: the tunnel is frontend-only, `app`, `media`, and `auth` sit on the internal backend network, and Caddy bridges both.

### Traffic Flow

Ingress is tunnel-only: Cloudflare edge → cloudflared → Caddy → `app:${APP_PORT:-3000}` (default 3000; `APP_PORT` is mapped from `PORT`) or the media routes. The authoritative diagram lives in `web-deploy-env/README.md`.

### Caddy Configuration

The `Caddyfile` (synced from `web-deploy-env/templates/Caddyfile`; symlink by default, copy with `--copy`) is documented in [`web-deploy-env/README.md`](../../web-deploy-env/README.md). In summary: it routes `/media/public/*`, `/media/private/*`, and `/media/uploads*` to the media service, blocks `/media/api*`, proxies the rest to `app:${APP_PORT:-3000}` (default 3000; `APP_PORT` is mapped from `PORT`), and injects security headers.

---

## Health Checks

Container health checks are defined in `web-deploy-env/templates/docker-compose.yml` and summarized in `web-deploy-env/README.md`.

The parent-owned check is the app's `/api/health` route, which runs inside the container and verifies:
1. HTTP server is listening on `PORT` (default 3000)
2. Next.js request handling is functional
3. SQLite database responds to `SELECT 1`

It does NOT go through Caddy — it hits `localhost:${PORT:-3000}` (default 3000) directly, isolating the check to the application layer.

---

## Automated Backups

`backup.sh` (symlinked from `web-deploy-env/scripts/backup.sh`) snapshots every SQLite database with `sqlite3 .backup`, archives the app, media, and auth data directories to `./backups/`, verifies a SHA-256 checksum, and rotates old archives. `restore.sh` restores the newest backup (or a given file) into the configured data directories after checking that services are stopped and the targets are empty. Options (`BACKUP_DIR`, `BACKUP_ROTATION_KEEP`, `BACKUP_DRY_RUN`) and the restore drill are documented in `web-deploy-env/docs/backup-restore.md`.

Schedule it on the host (for example via cron) as part of normal operations.

---

## Deployment Checklist

- [ ] Host setup complete (`./web-deploy-env/scripts/setup-host.sh`)
- [ ] Submodules initialized (`git submodule update --init --recursive`)
- [ ] `.env` file configured with `DOMAIN` and `TUNNEL_TOKEN`
- [ ] Application builds in devcontainer (`npm run build` and `npm run build:seed`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Deploy from host (`./deploy.sh`)
- [ ] Verify health endpoint
- [ ] Verify domain resolves and TLS works
- [ ] Configure automated backups (cron: `0 3 * * * /path/to/project/backup.sh`; the script resolves the project root)
