# Web Starter App

A production-ready Next.js starter application demonstrating the integration of two infrastructure toolkits as Git submodules:

- **[`agent-dev-env`](agent-dev-env/)** — Agentic development environment (Dev Container, skills, shared rules)
- **[`web-deploy-env`](web-deploy-env/)** — Deployment infrastructure (Docker, Caddy, Cloudflare Tunnel, SQLite)

Designed to be forked. The starter gives you a working Next.js 16 app with admin dashboard, SQLite database, authentication, and a complete Docker-based deployment pipeline out of the box.

---

## What You Get

| Layer | Technology | Provided By |
|---|---|---|
| **Application** | Next.js 16 (App Router), TypeScript strict | Parent project |
| **Database** | SQLite via better-sqlite3 (WAL mode) | Parent project |
| **Auth** | Shared auth service (accounts, password login, access/refresh tokens); app owns roles | `web-deploy-env` + parent client |
| **Development** | Dev Container, agent skills | `agent-dev-env` |
| **Testing** | Playwright (E2E), Vitest (unit) | Parent project |
| **Deployment** | Docker Compose, Caddy, Cloudflare Tunnel, backups | `web-deploy-env` |

---

## Directory Structure

```text
web-starter-app/
├── agent-dev-env/            # Git submodule — agentic development toolkit
├── web-deploy-env/           # Git submodule — deployment infrastructure
│
├── src/                      # Application source (Next.js App Router)
│   ├── app/                  # Pages, layouts, API routes
│   ├── components/           # Reusable UI components
│   └── lib/                  # Shared utilities (db, auth)
│
├── scripts/                  # Utility scripts (dev runner)
├── docs/                     # Architecture and feature documentation
├── e2e/                      # Playwright end-to-end tests
├── data/                     # Persistent service data (gitignored)
│   ├── app/                  # App data (SQLite)
│   ├── media/                # Media service storage
│   └── auth/                 # Auth service storage
├── backups/                  # Backup archives (gitignored)
│
├── .dockerignore             # Synced → web-deploy-env/templates/
├── Dockerfile                # Synced → web-deploy-env/templates/
├── docker-compose.yml        # Synced → web-deploy-env/templates/
├── Caddyfile                 # Synced → web-deploy-env/templates/
├── deploy.sh                 # Symlink → web-deploy-env/scripts/
├── down.sh                   # Symlink → web-deploy-env/scripts/
├── backup.sh                 # Symlink → web-deploy-env/scripts/
├── restore.sh                # Symlink → web-deploy-env/scripts/
│
├── package.json
├── AGENTS.md                 # Project-specific agent context
├── rules/                    # Project-specific rules
└── README.md
```

---

## Setup

```bash
# 1. Clone with submodules
git clone <repo-url> && cd web-starter-app
git submodule update --init --recursive

# 2. Bootstrap both toolkits (run on host, not in devcontainer)
#    web-deploy-env first: the agent image builds on its base images.
./web-deploy-env/scripts/setup-host.sh
./web-deploy-env/scripts/bootstrap.sh
./agent-dev-env/scripts/setup-host.sh
./agent-dev-env/scripts/bootstrap.sh

# 3. Open in VS Code → Reopen in Dev Container
# 4. Start developing (the first admin is created at app startup
#    from .env.app credentials)
npm run dev
```

---

## Development

### Quick Start

```bash
npm run dev        # Next.js dev server (PORT, default 3000, HMR)
npm test           # Vitest unit tests
npm run test:e2e   # Playwright headless E2E tests
```

`npm run dev` also starts the shared media and auth servers when their `go.mod` is present (the Go toolchain must be on `PATH`; `npm run dev:app` starts only Next.js). E2E tests run against the dev server Playwright starts; if `data/auth` predates your current admin password or dev settings, wipe it and restart (the first admin is recreated from `.env.app`).

A second dev checkout (clone or `git worktree`) runs alongside this one by setting the loopback ports in its own `.env` (each directory has its own `.env*`, `data/`, and `node_modules`) or overriding them in the shell:

```bash
PORT=3100 MEDIA_PORT=8181 AUTH_PORT=8182 npm run dev
```

`npm run test:e2e` uses the same `PORT` value (it reads `.env` and the shell).

Playwright loads `.env` + `.env.app` with the same precedence as the dev runner (the shell wins), including `ADMIN_USERNAME`/`ADMIN_PASSWORD`, so the E2E admin signs in with the account the app bootstrapped. If those values are missing, the tests fail with an actionable message rather than falling back to a different password.

### Key Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start dev server with hot reload |
| `npm run build` | Production build |
| `npm test` | Run unit tests (Vitest) |
| `npm run test:e2e` | Run E2E tests (Playwright, headless) |
| `npm run typecheck` | TypeScript strict-mode check |
| `npm run lint` | ESLint |
| `./deploy.sh` | Build and deploy via Docker |
| `./down.sh` | Stop all services |
| `./backup.sh` | Back up app, media, and auth data |
| `./restore.sh` | Restore a backup (services must be stopped; data dirs empty) |

---

## Architecture

### Application

A standard Next.js 16 App Router project with a public site and an admin dashboard. Authentication is delegated to the shared auth service (`web-deploy-env/auth-server/`): per-user scrypt passwords, login rate limits, and access/refresh tokens with immediate revocation. This app stores only the identity `sub` plus its own role assignments (`user_roles`). See [docs/features/authentication.md](docs/features/authentication.md) and [web-deploy-env/docs/auth-server.md](web-deploy-env/docs/auth-server.md).

### Deployment

The application runs as the `app` service alongside `media`, `auth`, `caddy`, and `tunnel`, managed by the `web-deploy-env` toolkit. See [web-deploy-env/README.md](web-deploy-env/README.md) for the authoritative service architecture, networks, and hardening.

Each project directory is one deployment; `./deploy.sh` derives and persists a deployment-scoped name so one host can run several deployments without collisions. See [Deployment identity](web-deploy-env/docs/deployment-identity.md) for the naming, assumptions, and isolation rules.

---

## Customizing for Production

This starter is designed to be forked. To make it your own:

1. **Replace the app** — Edit `src/` with your application code.
2. **Set your domain** — Add `DOMAIN` and `TUNNEL_TOKEN` to `.env`.
3. **Secure auth** — The auth service is the production-shaped boundary (revocable tokens, login rate limits); set `ADMIN_PASSWORD` in `.env.app` (the env-configured admin is enforced at startup) and consider MFA/passkeys only with explicit direction (see `web-deploy-env/docs/auth-server.md`).
4. **Create a Cloudflare tunnel** — Point it to `http://caddy:80`.
5. **Deploy** — Run `./deploy.sh` on your host machine.

See the deployment checklist in [web-deploy-env/README.md](web-deploy-env/README.md#deployment-checklist).

---

## Maintenance

### Dependency Updates

- **Security advisories:** apply immediately. Run `npm audit --omit=dev` and patch the affected chain.
- **Patch/minor:** refresh monthly. Run `npm outdated`, update compatible versions, then verify.
- **Majors:** evaluate quarterly (or when required by a security fix) and upgrade one package at a time.
- After any update, run the full verification matrix: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm audit --omit=dev`, and `npm run test:e2e` when UI behavior is affected.
- When shell scripts change, also run `shellcheck -x` on them (provided by the devcontainer; enforced in the toolkit CI).

### Submodule Updates

`agent-dev-env` and `web-deploy-env` are the source of truth for their own work:

```bash
git submodule update --remote agent-dev-env web-deploy-env
./web-deploy-env/scripts/setup-host.sh     # host only
./agent-dev-env/scripts/setup-host.sh      # host only
./web-deploy-env/scripts/bootstrap.sh       # builds the shared base images
./agent-dev-env/scripts/bootstrap.sh
```

Review each submodule's `TODO.md` for outstanding items. Before committing pointer bumps, prune completed tasks from those `TODO.md` files, commit the submodule changes upstream first, then `git add agent-dev-env web-deploy-env` and record the new SHAs. The authoritative task tracking for submodule work lives in `agent-dev-env/TODO.md` and `web-deploy-env/TODO.md`.

### Deploy Smoke Checklist

Reference: [web-deploy-env/docs/deploy-script.md](web-deploy-env/docs/deploy-script.md) and [web-deploy-env/docs/backup-restore.md](web-deploy-env/docs/backup-restore.md).

1. `./deploy.sh` completes and the services (including `app`, `media`, `auth`, and `caddy`) report healthy.
2. The internal `/api/health` probe exits 0 (`docker compose exec app node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`); public `/healthz` and `/api/health` return 404.
3. The public site loads over the Cloudflare tunnel with expected security headers.
4. Run `./backup.sh` and confirm the checksum/restore drill still passes.

---

## Design Philosophy

This project separates concerns across three layers:

- **`web-starter-app`** — Owns the application code, business logic, and database schema.
- **`agent-dev-env`** — Owns the development environment and reusable agent capabilities.
- **`web-deploy-env`** — Owns the deployment infrastructure and operational runbooks.

Improvements to the toolkits propagate to all downstream projects via `git submodule update --remote`. The parent project never modifies the submodules — it customizes through `rules/`, `AGENTS.md`, and its own `package.json`.

---

## Documentation

- [docs/architecture/](docs/architecture/) — Architecture decision records and design docs
- [docs/features/](docs/features/) — Feature specifications
- [agent-dev-env/README.md](agent-dev-env/README.md) — Development toolkit reference
- [web-deploy-env/docs/](web-deploy-env/docs/) — Deployment guides and runbooks
