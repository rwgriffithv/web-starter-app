# Project Structure

- **Date:** 2026-06-30
- **Scope:** Directory-level overview with key file annotations

## Directory Tree

```
web-starter-app/
├── .devcontainer/          # Devcontainer config; base/ is symlinked from agent-dev-env
├── .opencode/              # OpenCode agent runtime config and skills
├── agent-dev-env/          # Git submodule: agentic development toolkit
├── web-deploy-env/         # Git submodule: deployment infrastructure (Docker, Caddy, cloudflared)
├── data/                   # Persistent service data (gitignored)
│   ├── app/                # App storage: SQLite DB
│   ├── media/              # Media service storage: originals, derivatives, media.db
│   └── auth/               # Auth service storage: auth.db
├── backups/                # Backup archives from backup.sh (gitignored)
├── public/                 # Static assets served by Next.js
├── scripts/                # Utility scripts (dev runner, one-shot seed entry)
├── src/                    # Application source code (Next.js App Router)
│   ├── app/                # Pages, layouts, API routes
│   ├── components/         # Reusable UI components
│   ├── lib/                # Shared utilities (db/roles, auth, auth client, media client, backgrounds, site config)
│   └── test/               # Vitest setup
├── docs/                   # Architecture and feature documentation
├── e2e/                    # Playwright end-to-end tests
├── .env                    # Shared deployment values (gitignored; created by bootstrap)
├── .env.app                # App runtime values (gitignored; created by bootstrap)
├── .env.media              # Media service values (gitignored; created by bootstrap)
├── .env.auth               # Auth service values (gitignored; created by bootstrap)
├── .env.remote-dev         # Optional remote shell env (gitignored; created by init)
├── .dockerignore           # Synced from web-deploy-env/templates/.dockerignore
├── Dockerfile              # Synced from web-deploy-env/templates/Dockerfile.ts
├── docker-compose.yml      # Synced from web-deploy-env/templates/
├── Caddyfile               # Synced from web-deploy-env/templates/
├── deploy.sh               # Symlink → web-deploy-env/scripts/
├── down.sh                 # Symlink → web-deploy-env/scripts/
├── backup.sh               # Symlink → web-deploy-env/scripts/
├── restore.sh              # Symlink → web-deploy-env/scripts/
├── remote-dev.sh           # Symlink → agent-dev-env/scripts/ (optional remote shell)
├── setup.sh                # Submodule initialization orchestrator
├── vitest.config.ts        # Vitest configuration
├── playwright.config.ts    # Playwright configuration
├── next.config.mjs         # Next.js configuration
├── tsconfig.json           # TypeScript strict-mode config
├── tsconfig.seed.json      # CommonJS build for the production seed command (dist/)
├── package.json            # Dependencies and scripts
├── AGENTS.md               # Project agent instructions
├── LICENSE
└── README.md
```

## Key Directories

| Directory | Purpose |
|---|---|
| `src/app/` | Next.js App Router pages and API routes (`layout.tsx`, `page.tsx`, `route.ts`) |
| `src/components/` | Reusable client/server components with colocated `*.test.tsx` unit tests |
| `src/lib/` | Server-only utilities (`db.ts`, `auth.ts`) with colocated unit tests |
| `scripts/` | Utility scripts: the dev runner (`dev.mjs`) and the one-shot seed entry (`seed.ts`) |
| `docs/architecture/` | ADRs and design records for architectural decisions |
| `docs/features/` | Feature specifications (auth, admin, health, error handling) |
| `e2e/` | Playwright E2E specs (`*.spec.ts`) |
| `data/` | Service data roots (gitignored): `app/` (SQLite DBs), `media/` (originals, derivatives, `db/media.db`), `auth/` (`db/auth.db`) |
| `dist/` | Compiled one-shot seed command copied into the app image (gitignored build artifact) |
| `backups/` | Backup archives written by `backup.sh` (gitignored) |

Architecture documents are named `<kebab-case-topic>.md`; do not prefix the
filename with a date. Record the date in the document's `**Date:**` line.

## Template Sync Map

Root-level infrastructure files are synced from `web-deploy-env/`. Templates
are symlinked by default; `bootstrap.sh --copy` copies them into the project as
project-owned files. Utility scripts are always symlinked. Env files are created
from the authoritative `.env*.example` templates on first bootstrap; they are
never copied over, overwritten, blanked, merged, or migrated.

The ownership and precedence model for these files is in
[configuration.md](configuration.md).

**Templates (`--copy` supported):**

| Root File | Source |
|---|---|
| `Dockerfile` | `web-deploy-env/templates/Dockerfile.ts` |
| `.dockerignore` | `web-deploy-env/templates/.dockerignore` |
| `docker-compose.yml` | `web-deploy-env/templates/docker-compose.yml` |
| `Caddyfile` | `web-deploy-env/templates/Caddyfile` |

**Env files (created from examples on first bootstrap, then operator-owned):**

| Root File | Template |
|---|---|
| `.env` | `web-deploy-env/templates/.env.example` |
| `.env.app` | `web-deploy-env/templates/.env.app.example` |
| `.env.media` | `web-deploy-env/templates/.env.media.example` |
| `.env.auth` | `web-deploy-env/templates/.env.auth.example` |

**Utility scripts (always symlinked):**

| Root File | Source |
|---|---|
| `deploy.sh` | `web-deploy-env/scripts/deploy.sh` |
| `down.sh` | `web-deploy-env/scripts/down.sh` |
| `backup.sh` | `web-deploy-env/scripts/backup.sh` |
| `restore.sh` | `web-deploy-env/scripts/restore.sh` |
| `remote-dev.sh` | `agent-dev-env/scripts/remote-dev.sh` (optional) |

Copied templates are project-owned: a later `--copy` or `--symlink` run does not
overwrite them without `--force`. The `Dockerfile` uses Docker `ARG` defaults
instead of template processing.
