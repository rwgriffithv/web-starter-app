# Architecture Overview

- **Date:** 2026-12-19
- **Scope:** Full-stack architecture of the web-starter-app project

## Design Philosophy

The project follows a **server-first architecture** built on the Next.js App Router. Rendering, data fetching, and mutations are handled on the server by default. Client Components are used only where browser APIs or interactivity are required, and they are pushed to leaf nodes in the component tree.

The deployment infrastructure separates application logic from infrastructure plumbing via two Git submodules:

- `agent-dev-env/` — Agentic development toolkit (devcontainer, skills, shared rules)
- `web-deploy-env/` — Deployment infrastructure (Docker, Caddy, deployment scripts)

This separation means improvements to infrastructure or agent tooling propagate to all downstream projects via a submodule update, without touching application code.

## System Architecture

The application is the `app` service: Next.js App Router server components, Server Actions, and route handlers over a server-only SQLite database (WAL mode). It is deployed behind Caddy together with the shared `media`, `auth`, `speech`, and `message` services, with a Cloudflare Tunnel as the only ingress.

Service topology, networks, and container hardening are owned by [`web-deploy-env/README.md`](../../web-deploy-env/README.md); this document covers the application architecture. Public, capability-gated, and backend-only API boundaries are owned by [`web-deploy-env/docs/service-exposure.md`](../../web-deploy-env/docs/service-exposure.md): the app is the edge-facing BFF, while auth, media, speech, and the backend-only message service are classified there with their rationale and trade-offs. Configuration layering—env files, Compose, code defaults, and database settings—is recorded in [configuration.md](configuration.md) and follows the shared [configuration standards](../../agent-dev-env/rules/config-standards.md).

## Key Architectural Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Data fetching | Server Components | Eliminates client-server waterfall, reduces bundle size |
| Mutations | Server Actions | Type-safe, colocated with routes, no API boilerplate |
| Database | SQLite via better-sqlite3 | Zero-config, file-based, no external server process |
| Auth | Shared auth service issues opaque sessions and short-lived JWKS access tokens; app owns roles | Auth answers identity, the app answers permissions (see [Authentication](../features/authentication.md)) |
| Deployment | Multi-stage Docker | Dev dependencies stripped for lean production images |
| TLS | Cloudflare edge | The tunnel is outbound-only; Caddy serves HTTP behind it (see `web-deploy-env` docs) |

## Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Runtime | Node.js 26.15.0 on Debian 13 (trixie) | Pinned host/CI/container runtime (see [node-runtime.md](node-runtime.md)) |
| Framework | Next.js (App Router) | Server-first React, file-based routing |
| Language | TypeScript 6 (strict) | Type safety with no `any`; TS 7 awaits ESLint/compiler support |
| Database | better-sqlite3 (WAL mode) | Synchronous SQLite with concurrent read performance |
| Styling | Plain CSS (custom properties) | Zero-dependency, themeable via `:root` variables |
| Proxy | Caddy (alpine) | Reverse proxy, security headers, media/speech routing, and 404 blocks for backend-only auth/message routes |
| Tunnel | cloudflared | Outbound-only Cloudflare Tunnel |
| Development | OpenCode + Ollama | AI-assisted coding with reusable skills |

## Development Workflow

### 1. Host Setup (one-time)

Run the setup orchestrator from the project root. This initializes submodules,
configures the host, and bootstraps both toolkits:

```bash
./setup.sh
```

The orchestrator delegates to each submodule's lifecycle scripts in dependency
order. The scripts, their guards, and the copy-vs-symlink contract are owned by
[`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md);
the development image and toolchain are owned by
[`agent-dev-env/README.md`](../../agent-dev-env/README.md).

### 2. Open in Devcontainer

After host setup, open the project in VS Code and reopen in the devcontainer.
The config is at `.devcontainer/base/devcontainer.json` (symlinked from
`agent-dev-env/.devcontainer/base/`). Image contents, installed tools, and the
`configure.sh` checks are documented in
[`agent-dev-env/README.md`](../../agent-dev-env/README.md).

### 3. Start Development Server

From inside the devcontainer:

```bash
npm run dev
```

This starts Next.js on `PORT` (default 3000), plus the media server on `MEDIA_PORT` (default 8081), the auth server on `AUTH_PORT` (default 8082), and the message server on `MESSAGE_PORT` (default 8084) when their dependencies are installed (`npm run dev:app` starts only Next.js; `npm run message:dev` starts only the message service). In `all` mode the Go services start and are health-waited before Next.js so dev contract registration succeeds on a cold build; a missing `go.mod` is skipped with a warning and a health failure aborts before Next starts. Local dev supplies a loopback `MESSAGE_SERVICE_URL`, a shared `MESSAGE_API_TOKEN`, a service-only `MESSAGE_CURSOR_KEY`, and a default `PUBLIC_ORIGIN` of `http://localhost:${PORT}`; message SMTP is disabled unless `.env.message` configures it. The speech service is not part of the local dev runner; speech runs in the deployed Docker/Caddy stack and behind the E2E fixture. The dev server supports hot module replacement and displays errors in-browser.

In production, `deploy.sh` starts auth, media, speech, and message, waits for their health checks, then runs a one-shot seed job from the app image before starting the new app release. The seed registers the first-party auth client and the media/speech/message capability contracts (the message contract has four purposes), creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` (`.env.seed`) when auth has no accounts, enforces the configured account when `ADMIN_PASSWORD` is set, and seeds the optional active interrupt phrase profile when absent. An empty `ADMIN_PASSWORD` skips account reconciliation while contract registration still runs; a missing `ADMIN_USERNAME` outside development fails closed. A failed seed stops the new release; a previously running release keeps serving. Local development keeps a dev-only startup fallback. See [auth-initialization.md](auth-initialization.md).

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
npm run test:e2e      # wrapper: isolated stack + playwright test (headless)
npm run test:e2e:ui   # wrapper: isolated stack + playwright test --ui
```

E2E tests are in `e2e/`. `npm run test:e2e` is the authoritative entry point: it
preflights non-default loopback ports, generates per-run speech and message
management tokens, builds the seed and Go services, ensures Chromium under
`.cache/ms-playwright`, then starts a disposable stack under `.cache/e2e` and
launches Playwright. The stack includes auth, media, message, Next.js, a
test-only speech fixture that serves the management routes and a scripted
recognition WebSocket (no browser client or synthesis), and a test-only
loopback fake SMTP/HTTP sink for address verification and forwarding capture;
the app uses `PUBLIC_ORIGIN=http://127.0.0.1:${E2E_PORT}` with the message service
allowlist pinned to the same origin. Fresh disposable auth/message databases
receive the message contract directly, and the message suite covers direct
sends, forwarding, sealed-cursor pagination, label catalog, durable groups and
member visibility, fan-out, group/standalone threads and private replies,
explicit-audience broadcast without group/label, and outbox pagination.
Real microphone, AEC,
Opus, WSS, TTS, and live SMTP verification stay on the deployed Docker/Caddy
stack. The suite never attaches to the developer `.next` or `data/`
directories.

Both suites run inside the devcontainer. Playwright's Chromium cache is warmed
by `npm run e2e:install` or automatically by the wrapper; see
[`agent-dev-env/README.md`](../../agent-dev-env/README.md).

### 5. Build and Type Check

The production build can be run inside the devcontainer to verify compilation before deployment:

```bash
npm run build          # Next.js production build (compiles all routes)
npm run typecheck      # npx tsc --noEmit — standalone type check
npm run typecheck:test # npx tsc --noEmit -p tsconfig.test.json
npm run lint           # ESLint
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
| `/features/speech` | Dynamic | Signed-in speech demo: dictation, TTS, phrase detection, interrupt |
| `/messages` | Dynamic | Signed-in message inbox (`?state=archived` for archived) |
| `/messages/[id]` | Dynamic | Signed-in delivery detail, transitions, delete, reply, group/thread links, and start-thread form |
| `/messages/groups` | Dynamic | Signed-in durable group list/create form and label policies |
| `/messages/groups/[id]` | Dynamic | Signed-in group detail, directory visibility, membership/roles, messages, and group send |
| `/messages/threads/[id]` | Dynamic | Signed-in group/standalone thread view with distinct “Reply to group” / “Reply to selected members (this message only)” and standalone “Reply to thread participants” / “Add participants” controls |
| `/messages/outbox` | Dynamic | Signed-in sent messages list |
| `/messages/outbox/[id]` | Dynamic | Signed-in sent message detail with optional group/thread metadata, audience kind, fan-out progress/retry, sealed-cursor paginated deliveries and email jobs |
| `/messages/new` | Dynamic | Signed-in point-to-point send/reply form |
| `/messages/settings` | Dynamic | Signed-in display name and forwarding-address settings |
| `/messages/settings/confirm` | Dynamic | Signed-in explicit confirm action for the emailed verification token |
| `/about` | Dynamic | Architecture and stack description |
| `/login` | Dynamic | Authentication form |
| `/verify` | Dynamic | One-time verification link (generic account-token demo) |
| `/admin` | Dynamic | Admin dashboard (protected) |
| `/admin/users` | Dynamic | User management (protected) |
| `/admin/users/deleted` | Dynamic | Deleted accounts / permanent delete (protected) |
| `/admin/users/[sub]/sessions` | Dynamic | Another user's sessions, revoke one or all (protected) |
| `/admin/sessions` | Dynamic | Active sessions + session probe (protected) |
| `/admin/auth` | Dynamic | Runtime auth policy settings (protected) |
| `/admin/media` | Dynamic | Backgrounds, library link, and media server limits (protected) |
| `/admin/media/library` | Dynamic | Library grid + tus uploader (protected) |
| `/admin/media/asset/[id]` | Dynamic | Asset detail with one asset capability (protected) |
| `/admin/speech` | Dynamic | Speech settings, phrase profiles, and active interrupt profile (protected) |
| `/admin/messages` | Dynamic | Message stats, service-defined settings, label catalog/non-admin cap, and retention cleanup (protected) |
| `/admin/messages/groups` | Dynamic | All durable groups and failed fan-out discovery/retry (protected) |
| `/admin/messages/broadcast` | Dynamic | Durable one-shot all-active broadcast records over staged explicit audiences (status/history; protected) |
| `/admin/settings` | Dynamic | General settings: site name and runtime info (protected) |
| `/api/health` | Dynamic | Database-backed health check |
| `/api/auth/session` | Dynamic | Current-session probe |
| `/api/speech/capability` | Dynamic | Signed-in speech capability mint (optional request-scoped phrases profile) |
| `/api/admin/media/upload` | Dynamic | Admin background uploads |
| `/api/admin/media/upload-capability` | Dynamic | Bounded `media_upload` capability (admins only) |
| `/api/admin/media/finalize` | Dynamic | Publish an uploaded asset to the library |
| `404` | Dynamic | Custom not-found page |
| `error` | Client | Error boundary with retry |

Every route is request-rendered in the production build because the root layout
reads the current user (cookies) and the site name (SQLite); route-level
"Static" labels in earlier versions of this table were inaccurate.
