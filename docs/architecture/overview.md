# Architecture Overview

- **Date:** 2026-06-29
- **Scope:** Full-stack architecture of the web-starter-app project

## Design Philosophy

The project follows a **server-first architecture** built on the Next.js App Router. Rendering, data fetching, and mutations are handled on the server by default. Client Components are used only where browser APIs or interactivity are required, and they are pushed to leaf nodes in the component tree.

The deployment infrastructure separates application logic from infrastructure plumbing via two Git submodules:

- `agent-dev-env/` — Agentic development toolkit (devcontainer, skills, shared rules)
- `web-deploy-env/` — Deployment infrastructure (Docker, Caddy, deployment scripts)

This separation means improvements to infrastructure or agent tooling propagate to all downstream projects via a submodule update, without touching application code.

## System Architecture

The application is the `app` service: Next.js App Router server components, Server Actions, and route handlers over a server-only SQLite database (WAL mode). It is deployed behind Caddy together with the shared `media` and `auth` services, with a Cloudflare Tunnel as the only ingress.

Service topology, networks, and container hardening are owned by [`web-deploy-env/README.md`](../../web-deploy-env/README.md); this document covers the application architecture. Configuration layering—env files, Compose, code defaults, and database settings—is recorded in [configuration.md](configuration.md) and follows the shared [configuration standards](../../agent-dev-env/rules/config-standards.md).

## Key Architectural Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Data fetching | Server Components | Eliminates client-server waterfall, reduces bundle size |
| Mutations | Server Actions | Type-safe, colocated with routes, no API boilerplate |
| Database | SQLite via better-sqlite3 | Zero-config, file-based, no external server process |
| Auth | Shared auth service issues access/refresh tokens; app owns roles | Auth answers identity, the app answers permissions (see [auth-server.md](auth-server.md)) |
| Deployment | Multi-stage Docker | Dev dependencies stripped for lean production images |
| TLS | Cloudflare edge | The tunnel is outbound-only; Caddy serves HTTP behind it (see `web-deploy-env` docs) |

## Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Framework | Next.js (App Router) | Server-first React, file-based routing |
| Language | TypeScript (strict) | Type safety with no `any` |
| Database | better-sqlite3 (WAL mode) | Synchronous SQLite with concurrent read performance |
| Styling | Plain CSS (custom properties) | Zero-dependency, themeable via `:root` variables |
| Proxy | Caddy (alpine) | Reverse proxy, security headers, media routing |
| Tunnel | cloudflared | Outbound-only Cloudflare Tunnel |
| Development | OpenCode + Ollama | AI-assisted coding with reusable skills |

## Development Workflow

### 1. Host Setup (one-time)

Run the setup orchestrator from the project root. This initializes submodules, configures the host, and bootstraps both toolkits:

```bash
./setup.sh
```

This delegates to each submodule's `setup-host.sh` and `bootstrap.sh` scripts in dependency order:
1. **`web-deploy-env`** — Pulls Docker images (`caddy`, `cloudflared`), builds the `web-deploy-ts-base`, `web-deploy-go-base`, and `web-deploy-dev-base` images, syncs templates (symlink by default, `--copy`), and symlinks scripts
2. **`agent-dev-env`** — Installs `curl` and `zstd`, links the devcontainer and skills. Ollama is optional (`--install-ollama`); no models are downloaded, and `setup.sh` does not pass the flag.

Both `setup-host.sh` scripts have a devcontainer guard — they abort if run inside a devcontainer, since host-level operations (Docker, Ollama) belong on the host.

### 2. Open in Devcontainer

After host setup, open the project in VS Code and reopen in the devcontainer. The devcontainer config is at `.devcontainer/base/devcontainer.json` (symlinked from `agent-dev-env/.devcontainer/base/`).

The devcontainer:

- Inherits from the `web-deploy-dev-base` image (app runtime + Go toolchain + native build deps), provided by `web-deploy-env` by default
- Installs additional packages: SQLite CLI, ShellCheck, browser dependencies, and Google Chrome (for the Playwright MCP)
- Installs the editor/agent Go tools (`gofmt`, `gopls`, `staticcheck`, `golangci-lint`, `govulncheck`, `dlv`, `air`); login shells restore the Go path from `/etc/profile.d/go.sh`
- Installs OpenCode CLI globally (`@opencode/cli`, OpenCode v2)
- Runs `configure.sh` on creation to install OpenCode config, sync Playwright's Chromium to the project's `@playwright/test` version, and verify Ollama connectivity and the Go toolset

The `configure.sh` script validates:
- Ollama is reachable at `host.docker.internal:11434`
- Skills symlink exists under `.opencode/skills`
- Project rules and base env rules are present
- Playwright's Chromium matches the project's installed Playwright
- The Go toolchain and editor/agent Go tools are available

### 3. Start Development Server

From inside the devcontainer:

```bash
npm run dev
```

This starts Next.js on `PORT` (default 3000), plus the media server on `MEDIA_PORT` (default 8081) and the auth server on `AUTH_PORT` (default 8082) when their dependencies are installed (`npm run dev:app` starts only Next.js). The dev server supports hot module replacement and displays errors in-browser.

In production, `deploy.sh` runs a one-shot seed job from the app image after auth is healthy and before the new app release starts; it creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` (`.env.app`) when the auth service has no accounts and enforces the configured account on every seed run when `ADMIN_PASSWORD` is set. An empty value skips reconciliation and leaves existing accounts untouched. A failed seed stops the new release; a previously running release keeps serving. Local development keeps a dev-only startup fallback.

### 4. Run Tests

The project includes both unit tests (Vitest) and end-to-end tests (Playwright).

**Unit tests** cover library code and components:

```bash
npm test             # vitest run — single run
npm run test:watch   # vitest — watch mode
```

Test files are colocated with source code using the `.test.ts` / `.test.tsx` naming convention. Run `npm test` for the current files and counts.

**End-to-end tests** verify full-page flows in a headless Chromium browser:

```bash
npm run test:e2e      # playwright test — headless
npm run test:e2e:ui   # playwright test --ui — interactive UI mode
```

E2E tests are in `e2e/` directory. The Playwright config automatically starts the dev server via `webServer` config. Run `npm run test:e2e` for the current specs; media specs also need the media service, which `npm run dev` starts.

Both test suites are designed to be run inside the devcontainer, where `configure.sh` syncs Playwright's Chromium from the project's `@playwright/test` (the image ships Google Chrome for the Playwright MCP, not a Playwright browser).

### 5. Build and Type Check

The production build can be run inside the devcontainer to verify compilation before deployment:

```bash
npm run build       # Next.js production build (compiles all routes)
npm run typecheck   # npx tsc --noEmit — standalone type check
npm run lint        # ESLint
```

The build pipeline compiles all routes, resolves imports, and generates the `.next` output directory. The typecheck step validates TypeScript strict mode independently of the Next.js build.

### 6. Deploy (host only, not in devcontainer)

Deployment must run on the host machine, not inside the devcontainer. The deploy script enforces this with a devcontainer guard.

See [Deployment Pipeline](deployment-pipeline.md) for full details.

### Development Cycle Summary

```
Host Machine                         Devcontainer (Docker)
────────────                         ────────────────────
./setup.sh (one-time)
    │
    ▼
Open in VS Code → Reopen in Devcontainer
                                        │
                                        ▼
                                    npm run test
                                    npm run dev        ← iterate
                                    npm run build      ← verify
                                    npm run typecheck  ← verify
                                    npm run test:e2e   ← verify
                                        │
                                        ▼
Host: ./deploy.sh (production deploy)
```

## Route Map

| Route | Type | Purpose |
|---|---|---|
| `/` | Dynamic | Landing page with feature cards and optional background |
| `/features` | Dynamic | Full feature listing |
| `/about` | Dynamic | Architecture and stack description |
| `/login` | Dynamic | Authentication form |
| `/verify` | Dynamic | One-time verification link (generic account-token demo) |
| `/admin` | Dynamic | Admin dashboard (protected) |
| `/admin/users` | Dynamic | User management (protected) |
| `/admin/users/deleted` | Dynamic | Deleted accounts / permanent delete (protected) |
| `/admin/sessions` | Dynamic | Active sessions + probe/refresh (protected) |
| `/admin/auth` | Dynamic | Runtime auth policy settings (protected) |
| `/admin/media` | Dynamic | Backgrounds and media server limits (protected) |
| `/admin/settings` | Dynamic | General settings: site name and runtime info (protected) |
| `/api/health` | Dynamic | Database-backed health check |
| `/api/auth/refresh` | Dynamic | Rotate the session's access/refresh cookies |
| `/api/auth/session` | Dynamic | Introspection-based session probe |
| `/api/media/upload-grant` | Dynamic | Mint a tus upload grant (admins only) |
| `/api/admin/media/upload` | Dynamic | Admin background uploads |
| `404` | Dynamic | Custom not-found page |
| `error` | Client | Error boundary with retry |

Every route is request-rendered in the production build because the root layout
reads the current user (cookies) and the site name (SQLite); route-level
"Static" labels in earlier versions of this table were inaccurate.
