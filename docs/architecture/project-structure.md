# Project Structure

- **Date:** 2026-12-11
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
│   ├── auth/               # Auth service storage: auth.db and signing keys
│   ├── speech/             # Speech service config storage: settings and phrase profiles (speech.db)
│   └── message/            # Message service storage: messages, addresses, email jobs, settings (message.db)
├── backups/                # Backup archives from backup.sh (gitignored)
├── public/                 # Static assets served by Next.js
├── scripts/                # Utility scripts (dev runner, config checks, E2E wrapper, one-shot seed)
├── src/                    # Application source code (Next.js App Router)
│   ├── app/                # Pages, layouts, API routes
│   ├── components/         # Reusable UI components
│   ├── lib/                # Shared utilities (db/roles, auth, media, speech contract/profile/format, message contract, site config)
│   └── test/               # Vitest setup
├── docs/                   # Architecture and feature documentation
├── e2e/                    # Playwright end-to-end tests
├── .env                    # Shared deployment values (gitignored; created by bootstrap)
├── .env.app                # App runtime values (gitignored; bootstrap + setup.sh)
├── .env.seed               # Seed-only first-admin and initial profile values (gitignored; bootstrap + setup.sh)
├── .env.media              # Media service values (gitignored; created by bootstrap)
├── .env.auth               # Auth service values (gitignored; created by bootstrap)
├── .env.speech             # Speech service values (gitignored; created by bootstrap)
├── .env.message            # Message service values (gitignored; created by bootstrap)
├── .env.remote-dev         # Optional remote shell env (gitignored; created by init)
├── .npmrc                  # npm engine-strict install guard
├── .nvmrc                  # Host/CI Node pin (26.15.0)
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
├── tsconfig.seed.json      # Node16-resolution build for the production seed command (dist/)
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
| `src/lib/` | Server-only utilities (`db.ts`, `auth.ts`, media/speech clients and contracts, message contract) with colocated unit tests |
| `scripts/` | Utility scripts: the dev runner (`dev.mjs`), config and Node pin checkers, the E2E wrapper, and the one-shot seed entry (`seed.ts`) |
| `docs/architecture/` | ADRs and design records for architectural decisions |
| `docs/features/` | Feature specifications (auth, admin, media, speech, health, error handling) |
| `e2e/` | Playwright E2E specs (`*.spec.ts`) and the test-only speech fixture |
| `data/` | Service data roots (gitignored): `app/` (SQLite DBs), `media/` (originals, derivatives, `db/media.db`), `auth/` (`db/auth.db` and keys), `speech/` (config-only `db/speech.db`), `message/` (messages, addresses, email jobs, `db/message.db`) |
| `dist/` | Compiled one-shot seed command copied into the app image (gitignored build artifact) |
| `backups/` | Backup archives written by `backup.sh` (gitignored) |

Architecture documents are named `<kebab-case-topic>.md`; do not prefix the
filename with a date. Record the date in the document's `**Date:**` line.

## Template Sync

Root-level infrastructure files (`Dockerfile`, `.dockerignore`,
`docker-compose.yml`, `Caddyfile`) and the lifecycle scripts are installed by
`web-deploy-env` at bootstrap; `.env*` files are created from their examples.
The copy-vs-symlink contract, env initialization semantics, and the exact
source for every file are owned by
[`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md)
and [`web-deploy-env/README.md`](../../web-deploy-env/README.md). The parent
does not maintain a second sync table.
