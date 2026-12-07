# Project Agent Instructions

## Project Purpose
A production-ready Next.js starter web application with admin dashboard, SQLite database, and Docker-based deployment via Cloudflare Tunnel + Caddy.

## Architecture
- **Framework**: Next.js App Router — server-first by default
- **Language**: TypeScript (strict mode), no `any` allowed
- **Database**: SQLite via better-sqlite3 (WAL mode), server-only access
- **Auth**: Shared auth service (`web-deploy-env/auth-server/`, backend-only) issues access/refresh tokens; this app owns roles (`user_roles`) and permission checks
- **Deployment**: Multi-stage Docker → Caddy reverse proxy → Cloudflare Tunnel

## Directory Structure
- `src/app/` — App Router pages and API routes
- `src/lib/` — Shared utilities (db, auth)
- `src/components/` — Reusable UI components
- `scripts/` — Utility scripts (dev runner)
- `data/` — Service data roots, gitignored (`app/`, `media/`, `auth/`; layout owned by web-deploy-env docs)
- `Dockerfile` — Synced from web-deploy-env template (symlink by default, `--copy`; multi-stage build)
- `.dockerignore` — Synced from web-deploy-env template (symlink by default, `--copy`; reduces build context)

## Conventions
- Server Actions via `"use server"` in dedicated files (`actions.ts`)
- Structured return types `{ success, data?, error? }` from actions
- SQLite queries return typed interfaces from `src/lib/db.ts`
- Admin routes protected via `isAdmin()` check in layout
- No Client Components unless interactivity requires it

Project rules live in `rules/`; read the relevant one for the task. Shared rules are indexed in `agent-dev-env/rules/rules.md`.

## Testing
- **Unit tests:** Vitest with testing-library + jsdom, files colocated as `*.test.ts(x)`
- **E2E tests:** Playwright with Chromium, files in `e2e/`, auto-starts dev server
- **MCP integration:** Playwright MCP for browser automation, SQLite MCP connected to `data/app/sqlite/dev.db`

## Key Commands
- `npm run dev` — Start dev server
- `npm run build` — Production build
- `npm test` — Run unit tests (Vitest)
- `npm run test:watch` — Unit tests in watch mode
- `npm run test:e2e` — Run E2E tests (Playwright, headless)
- `npm run test:e2e:ui` — Run E2E tests with Playwright UI mode
- `npm run typecheck` — Standalone TypeScript check
- `npm run lint` — ESLint
- `./deploy.sh` — Docker deployment
- `./down.sh` — Stop and tear down services
- `./backup.sh` — Database backup
- `./restore.sh` — Restore a backup into the configured data directories

## Submodules
- `agent-dev-env/` — Agentic development toolkit (skills, rules, devcontainer)
- `web-deploy-env/` — Deployment infrastructure (templates, scripts)

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
