# Deployment Pipeline

- **Date:** 2026-06-29
- **Scope:** Build, test, and deploy workflows using the web-deploy-env toolkit

## Overview

The deployment infrastructure is sourced entirely from the `web-deploy-env` Git submodule. Templates are symlinked or generated at bootstrap time. This ensures that infrastructure improvements can propagate to all downstream projects via a submodule update.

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
| Pull `caddy` | Pre-caches the reverse proxy image |
| Pull `cloudflare/cloudflared` | Pre-caches the tunnel image |

### `scripts/bootstrap.sh`

Idempotent project bootstrapping. Must run on the host after `setup-host.sh`.

| Step | Details |
|---|---|---|
| Build `local/web-deploy-ts-base:latest` | Webapp runtime base from `Dockerfile.ts-base` (Node.js 22-slim + system libs) |
| Build `local/web-deploy-go-base:latest` | Go service runtime base from `Dockerfile.go-base` (Debian slim + UID 1000) |
| Build `local/web-deploy-dev-base:latest` | Development base from `Dockerfile.dev-base` (webapp base + Go toolchain + native build deps) |
| Create data directories | Ensures the app SQLite, media, and auth storage roots exist (backups are created by `backup.sh`) |
| Symlink `Dockerfile` | Points to `web-deploy-env/templates/Dockerfile.ts` |
| Symlink `.dockerignore` | Points to `web-deploy-env/templates/.dockerignore` |
| Symlink `docker-compose.yml` | Points to `web-deploy-env/templates/docker-compose.yml` |
| Symlink `Caddyfile` | Points to `web-deploy-env/templates/Caddyfile` |
| Symlink `deploy.sh` | Points to `web-deploy-env/scripts/deploy.sh` |
| Symlink `down.sh` | Points to `web-deploy-env/scripts/down.sh` |
| Symlink `backup.sh` | Points to `web-deploy-env/scripts/backup.sh` |

### Base Image Lineage

`web-deploy-ts-base` is the webapp runtime base; `web-deploy-go-base` is the backend service runtime base; `web-deploy-dev-base` is the development-only superset:

```text
Deployment (runtime only)
web-deploy-ts-base (Node.js 22 + system libs)
    └── web-deploy-env/templates/Dockerfile.ts
        ├── build stage: npm ci --ignore-scripts + npm run build
        └── prod stage: standalone output + public/, runs node server.js

web-deploy-go-base (Debian slim + UID 1000, no Node, no Go toolchain)
    └── Go service images (templates/Dockerfile.go, media-server/Dockerfile)

Development (never deployed)
web-deploy-dev-base (FROM web-deploy-ts-base + Go toolchain + native build deps)
    └── agent-dev-env/.devcontainer/base/Dockerfile
        adds: agentic/editor tooling, @opencode/cli, Google Chrome, Playwright deps
        ▼
        agent-dev-env image (development + Playwright MCP)
```

Docker images are single-parent: the development base inherits the webapp base and layers the Go toolchain, so the Go runtime base stays toolchain-free. Playwright's Chromium is not baked into any image; `configure.sh` installs it from the project's `@playwright/test` after the devcontainer is created.

---

## Phase 2: Build & Test (Inside Devcontainer)

Development, compilation, and verification happen inside the devcontainer. The image provides Node.js 22, SQLite CLI, ShellCheck, Google Chrome, and OpenCode; the project's installed dev dependencies provide TypeScript and Playwright.

### First-Boot Initialization

Tables are auto-created on first database connection, and the essential first admin is created by the webapp at startup (`src/instrumentation.ts` → `src/lib/initial-admin.ts`) when the auth service has no accounts yet, using `ADMIN_USERNAME`/`ADMIN_PASSWORD` from `.env.app` (no password configured → no admin is created and a warning is logged). The env-configured admin's role and password are enforced on every boot. Compose orders webapp start after a healthy auth service; startup retries cover transient unavailability. This is initialization, identical in dev and production — there is no seeding step in `setup.sh` or `deploy.sh`.

Directory creation for all three services remains `bootstrap.sh`'s job.

### Development Server

```bash
npm run dev        # starts Next.js (3000), the media server (8081), and the auth server (8082) with HMR
```

The dev server supports:
- Hot module replacement — saves reflect instantly in the browser
- Error overlay — compilation and runtime errors display in-browser
- API route reloading — route handlers recompile on change

### Production Build Verification

Before deploying, verify the production build inside the devcontainer:

```bash
npm run build      # next build — compiles all routes, resolves imports
```

The build output shows:
- Each route and its size (static vs dynamic)
- First Load JS bundle size
- Any compilation warnings or errors

### Type Checking

Run TypeScript strict-mode validation independently:

```bash
npm run typecheck  # tsc --noEmit
```

This catches type errors that the Next.js build might not surface (e.g., in `.ts` files not imported by pages).

### Database Verification

Verify the database schema and seed data:

```bash
sqlite3 data/app/sqlite/dev.db ".tables"          # Should show: site_config  user_roles  verified_identities
sqlite3 data/auth/db/auth.db "SELECT username, name FROM users;"  # Should show the demo accounts
```

---

## Phase 3: Production Deployment (Host Only)

Deployment runs on the host machine. The `deploy.sh` script (symlinked to `web-deploy-env/scripts/deploy.sh`) enforces a devcontainer guard — it aborts with an error if `REMOTE_CONTAINERS` or `CODESPACES` is set.

### Prerequisites

| Requirement | Details |
|---|---|
| `.env` file | Must define `DOMAIN` and `TUNNEL_TOKEN` |
| Docker | Docker Engine + Compose plugin (v2) or standalone `docker-compose` (v1) |

Example `.env`:

```env
DOMAIN=app.yourdomain.com
TUNNEL_TOKEN=your_cloudflare_tunnel_token
```

### Deploy Command

```bash
./deploy.sh
```

### Deploy Script Steps

| Step | Description |
|---|---|
| 1. Validate env vars | Checks `DOMAIN` and `TUNNEL_TOKEN` are non-empty |
| 2. Detect Compose | Prefers `docker compose` (v2), falls back to `docker-compose` (v1) |
| 3. Build images | Runs `docker compose build` with BuildKit inline cache (`--pull` / `--no-cache` only when requested) |
| 4. Start services | Runs `docker compose up -d` (detached) |
| 5. Health check | Waits 5 seconds, then checks each service status via `docker compose ps` |

### Docker Compose Services

Service lifecycle commands (`build`, `up`, `logs`, `down`) are documented in the Operation section of `web-deploy-env/README.md`. `deploy.sh` wraps the build and start steps.

### Health Check Verification

After deployment, verify all services are healthy:

```bash
docker compose ps
# NAME                STATUS
# web-starter-webapp  Up 2 minutes (healthy)
# web-starter-media   Up 2 minutes (healthy)
# web-starter-auth    Up 2 minutes (healthy)
# web-starter-caddy   Up 2 minutes (healthy)
# web-starter-tunnel  Up 2 minutes
```

The application health endpoint can be tested directly (inside the Docker network):

```bash
curl http://localhost:3000/api/health
# {"status":"ok","database":"connected"}
```

---

## Multi-Stage Docker Build

### `Dockerfile`

Symlinked from `web-deploy-env/templates/Dockerfile.ts`; that file is the authoritative build definition. Both stages use `web-deploy-ts-base`:

- **build** (`${DEV_BASE_IMAGE}`) — copies the package manifests, runs `npm ci --ignore-scripts`, copies the app, then `npm run build`.
- **prod** (`${PROD_BASE_IMAGE}`) — copies the standalone `.next` output, static assets, and `public/`, runs as the `developer` user, and starts with `node server.js` on port 3000.

The final image contains no source code and no dev dependencies.

### Build Arguments

| ARG | Default | Override |
|---|---|---|
| `IMAGE_REGISTRY` | `local` | `--build-arg IMAGE_REGISTRY=ghcr.io/myorg` |
| `DEV_BASE_IMAGE` | `${IMAGE_REGISTRY}/web-deploy-ts-base:latest` | `--build-arg DEV_BASE_IMAGE=custom/dev:latest` |
| `PROD_BASE_IMAGE` | `${IMAGE_REGISTRY}/web-deploy-ts-base:latest` | `--build-arg PROD_BASE_IMAGE=custom/prod:latest` |

Override at build time:

```bash
docker compose build --build-arg IMAGE_REGISTRY=ghcr.io/myorg
```

---

## Service Architecture

### Service Stack

The stack runs five services (`webapp`, `media`, `auth`, `caddy`, `tunnel`). `web-deploy-env/README.md` owns the service table, image versions, networks, and container hardening.

### Network Isolation

`web-deploy-env/README.md` owns the service topology and network isolation: the tunnel is frontend-only, `webapp`, `media`, and `auth` sit on the internal backend network, and Caddy bridges both.

### Traffic Flow

Ingress is tunnel-only: Cloudflare edge → cloudflared → Caddy → `webapp:3000` or the media routes. The authoritative diagram lives in `web-deploy-env/README.md`.

### Caddy Configuration

The `Caddyfile` (symlinked from `web-deploy-env/templates/Caddyfile`) is documented in [`web-deploy-env/README.md`](../../web-deploy-env/README.md). In summary: it routes `/media/public/*`, `/media/private/*`, and `/media/uploads*` to the media service, blocks `/media/api*`, proxies the rest to `webapp:3000`, and injects security headers.

---

## Health Checks

Container health checks are defined in `web-deploy-env/templates/docker-compose.yml` and summarized in `web-deploy-env/README.md`.

The parent-owned check is the webapp's `/api/health` route, which runs inside the container and verifies:
1. HTTP server is listening on port 3000
2. Next.js request handling is functional
3. SQLite database responds to `SELECT 1`

It does NOT go through Caddy — it hits `localhost:3000` directly, isolating the check to the application layer.

---

## Automated Backups

`backup.sh` (symlinked from `web-deploy-env/scripts/backup.sh`) snapshots every SQLite database with `sqlite3 .backup`, archives the `data` and `media` trees to `./backups/`, verifies a SHA-256 checksum, and rotates old archives. Options (`BACKUP_DIR`, `BACKUP_ROTATION_KEEP`, `BACKUP_DRY_RUN`) and the restore drill are documented in `web-deploy-env/docs/backup-restore.md`.

Schedule it on the host (for example via cron) as part of normal operations.

---

## Deployment Checklist

- [ ] Host setup complete (`./setup.sh`)
- [ ] Submodules initialized (`git submodule update --init --remote`)
- [ ] `.env` file configured with `DOMAIN` and `TUNNEL_TOKEN`
- [ ] Application builds in devcontainer (`npm run build`)
- [ ] Type check passes (`npm run typecheck`)
- [ ] Deploy from host (`./deploy.sh`)
- [ ] Verify health endpoint
- [ ] Verify domain resolves and TLS works
- [ ] Configure automated backups (cron: `0 3 * * * /path/to/backup.sh`)
