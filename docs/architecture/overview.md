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
| Auth | Shared auth service issues opaque sessions, short-lived JWKS access tokens, and capability tokens; app owns roles | Auth answers identity, the app answers permissions (see [Authentication](../features/authentication.md)) |
| Message crypto | Browser E2EE, app-managed E2, or plaintext explicit per send | Service stores one bounded opaque envelope and never sees plaintext content in E2EE or managed modes (see [Messages](../features/messages.md)) |
| Deployment | Multi-stage Docker | Dev dependencies stripped for lean production images |
| TLS | Cloudflare edge | The tunnel is outbound-only; Caddy serves HTTP behind it (see `web-deploy-env` docs) |

## Technology Stack

| Layer | Technology | Purpose |
|---|---|---|
| Runtime | Node.js 26.15.1 on Debian 13 (trixie) | Pinned host/CI/container runtime (see [node-runtime.md](node-runtime.md)) |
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

### 3. Install Dependencies and Start Development Server

From inside the devcontainer, install the locked dependencies once, then start the local stack:

```bash
npm ci
npm run dev
```

Local development and the isolated Playwright E2E stack run as native processes inside the devcontainer; they do not require host Docker or a host deployment.

This starts Next.js on `PORT` (default 3000), plus the media server on `MEDIA_PORT` (default 8081), the auth server on `AUTH_PORT` (default 8082), and the message server on `MESSAGE_PORT` (default 8084) when their dependencies are installed (`npm run dev:app` starts only Next.js; `npm run message:dev` starts only the message service). In `all` mode the Go services start and are health-waited before Next.js so dev contract registration succeeds on a cold build; a missing `go.mod` is skipped with a warning and a health failure aborts before Next starts. Local dev supplies a loopback `MESSAGE_SERVICE_URL`, a shared `MESSAGE_API_TOKEN`, a service-only `MESSAGE_CURSOR_KEY`, and a default `PUBLIC_ORIGIN` of `http://localhost:${PORT}`; message SMTP is disabled unless `.env.message` configures it. The speech service is not part of the local dev runner; speech runs in the deployed Docker/Caddy stack and behind the E2E fixture. The dev server supports hot module replacement and displays errors in-browser.

In production, `deploy.sh` starts the present backend services and waits for their health checks, then runs a one-shot seed job from the app image before starting the new app release. The seed registers the first-party auth client and the present services' capability contracts (the message contract is revision 3 with five purposes: `message_box`, `message_send`, `message_notifications`, owned-only `message_group_manage`, and `message_moderation`), creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` (`.env.seed`) when auth has no accounts, enforces the configured account when `ADMIN_PASSWORD` is set, and seeds the optional active interrupt phrase profile when absent. An empty `ADMIN_PASSWORD` skips account reconciliation while contract registration still runs; a missing `ADMIN_USERNAME` outside development fails closed. A failed seed stops the new release; a previously running release keeps serving. Local development keeps a dev-only startup fallback. See [auth-initialization.md](auth-initialization.md).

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
preflights non-default loopback ports, generates per-run speech, message, and
cursor/content secrets, builds the seed and Go services, ensures Chromium under
`.cache/ms-playwright`, then starts a disposable stack under `.cache/e2e` and
launches Playwright. The stack includes auth, media, message, Next.js, a
test-only speech fixture that serves the management routes and a scripted
recognition WebSocket (no browser client or synthesis), and a test-only
loopback fake SMTP/HTTP sink for address verification and metadata-only
notification capture; the app uses
`PUBLIC_ORIGIN=http://127.0.0.1:${E2E_PORT}` with the message service origin
validation pinned to the same value. Fresh disposable auth/message databases
receive the revision 3 message contract directly, and the serial message suite
covers E2EE identity/recovery/group setup/two-phase send/decrypt/restore,
managed/plaintext flows, admin read-only all-group visibility and sender-only
retry, recipient notification preferences/mutes and metadata-only email,
fresh direct groups and bounded titles, P19 first-reply threads/flat replies
and a public-board demonstration, P20/P21 limitations and identity reset,
block-word moderation, manual warnings, messaging-scoped bans, and the
moderation directory, auth keyset pagination, cursor recovery, and the
composer-driven broadcast flow. Real microphone, AEC, Opus, WSS, TTS, and live SMTP verification stay on
the deployed Docker/Caddy stack. The suite never attaches to the developer
`.next` or `data/` directories.

Both suites run inside the devcontainer. Local development and browser E2E run as
native processes without host Docker; only a host deployment uses the Docker
Compose stack. Playwright's Chromium cache is warmed by `npm run e2e:install` or
automatically by the wrapper; see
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
| `/messages` | Dynamic | Signed-in message home: unified conversation list and `New conversation` entry point for direct-message and group creation |
| `/messages/[id]` | Dynamic | Signed-in conversation detail: metadata, directory visibility, membership/roles, root-only message timeline with thread links, send form, and E2EE setup/repair entry |
| `/messages/conversations` | Dynamic | Redirect to `/messages` (the conversation list moved to the messages home) |
| `/messages/inbox` | Dynamic | Signed-in flat delivery inbox (`?state=archived` for archived) |
| `/messages/inbox/[id]` | Dynamic | Signed-in delivery detail, transitions, delete, direct reply, conversation/thread links, and reply-in-thread entry |
| `/messages/threads/[id]` | Dynamic | Signed-in thread view starting at a root message's first reply, with nested reply tree and reply controls |
| `/messages/outbox` | Dynamic | Signed-in sent messages list |
| `/messages/outbox/[id]` | Dynamic | Signed-in sent message detail with group/thread metadata, fan-out progress, sender-only failed-fanout retry, and cursor-paginated deliveries (no notification job/skip state) |
| `/messages/new` | Dynamic | Signed-in unified conversation creation: Direct message (1..N recipients, explicit protection, compose/send) and Group (configured named groups with protection, initial members, and member limit) |
| `/messages/settings` | Dynamic | Signed-in display name, notification address/preferences/mutes, and E2EE identity/recovery/backup/reset settings |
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
| `/admin/media` | Dynamic | Backgrounds (Upload/Browse picker), library link, and media server limits (protected) |
| `/admin/media/library` | Dynamic | Public/Private media library tabs with search, tags, visibility-aware uploader, cards, and pagination (protected) |
| `/admin/media/asset/[id]` | Dynamic | Public/private asset detail with visibility-appropriate delivery and tags (protected) |
| `/admin/speech` | Dynamic | Speech settings, phrase profiles, and active interrupt profile (protected) |
| `/admin/messages` | Dynamic | Message stats, service-defined settings, structured label catalog/non-admin cap, and retention cleanup (protected) |
| `/admin/messages/groups` | Dynamic | Read-only all durable groups (including direct/expanded/deleted) and failed-fan-out discovery (protected) |
| `/admin/messages/broadcast` | Dynamic | Plaintext subject/body composer over staged all-active audiences with a creator-only tab-open auto-runner and bounded durable records (protected) |
| `/admin/messages/moderation` | Dynamic | Single blocked-word list editor with revision CAS, searchable/filterable/sortable moderation user directory with pagination, user moderation lookup/history, manual warning issues/revocation, messaging ban/unban, and bounded audit-event history (protected) |
| `/admin/settings` | Dynamic | General settings: site name and runtime info (protected) |
| `/api/health` | Dynamic | Database-backed health check |
| `/api/auth/session` | Dynamic | Current-session probe |
| `/api/speech/capability` | Dynamic | Signed-in speech capability mint (optional request-scoped phrases profile) |
| `/api/admin/media/upload` | Dynamic | Admin picker upload staging (`{assetId}` only) |
| `/api/admin/media/upload-capability` | Dynamic | Bounded `media_upload` capability (admins only) |
| `/api/admin/media/finalize` | Dynamic | Picker background target or library publication with optional tags |
| `/api/admin/media/derivative-status` | Dynamic | Validated status-only manifests for pending admin media (admins only) |
| `/api/media/background-status` | Dynamic | Public home background video status |
| `404` | Dynamic | Custom not-found page |
| `error` | Client | Error boundary with retry |

Every route is request-rendered in the production build because the root layout
reads the current user (cookies) and the site name (SQLite); route-level
"Static" labels in earlier versions of this table were inaccurate.
