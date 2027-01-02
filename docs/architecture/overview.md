# Architecture Overview

- **Date:** 2026-12-30
- **Scope:** Full-stack architecture of the web-starter-app project

## Design Philosophy

The application is split into a client-rendered **Vue 3 + Vite SPA** (`client/`,
source in `client/src/`) and an app-owned **Go HTTP/PostgreSQL server** (`server/`). The SPA is served as
static assets by Caddy; browser data reads and mutations cross `/api/*` to the
Go app server. There is no Node.js production runtime.

Deployment infrastructure is separated from application code through two Git
submodules:

- `agent-dev-env/` — Agentic development toolkit (devcontainer, skills, shared rules)
- `web-deploy-env/` — Deployment infrastructure (Docker, Caddy, shared Go
  services, deployment scripts)

Improvements to infrastructure or agent tooling propagate to downstream
projects through a submodule update without touching application code.

## System Architecture

The application is the `app` service: a Go `app-server` binary that owns
session cookie mediation, same-origin checks, app roles, PostgreSQL state,
service-token calls, capability minting, message envelope crypto, and the seed
job. Cross-replica coordination (maintenance leadership, admin delete/ban
transitions, shared stats/fencing) uses PostgreSQL advisory locks, fencing
leases, and DB-time predicates. Caddy (built from the root `Dockerfile` `caddy` target) serves the baked
Vite `dist/` assets at `/srv/app` and proxies `/api/*` through the shared
`(app_proxy)` snippet to the app service. The app runs alongside the shared
`media`, `auth`, `speech`, and `message` services, with a Cloudflare Tunnel as
the only ingress.

Service topology, networks, and container hardening are owned by
[`web-deploy-env/README.md`](../../web-deploy-env/README.md) and
[`web-deploy-env/docs/app-service-contract.md`](../../web-deploy-env/docs/app-service-contract.md).
Public, capability-gated, and backend-only API boundaries are owned by
[`web-deploy-env/docs/service-exposure.md`](../../web-deploy-env/docs/service-exposure.md):
the app is the edge-facing BFF, while auth, media, speech, and the backend-only
message service are classified there. Configuration layering is recorded in
[configuration.md](configuration.md) and follows the shared
[configuration standards](../../agent-dev-env/rules/config.md).
The exact BFF route table lives in
[api-parity-inventory.md](api-parity-inventory.md).

## Key Architectural Decisions

| Decision       | Choice                                                                                        | Rationale                                                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser UI     | Vue 3 + Vite SPA with Vue Router and Pinia                                                    | Static assets, no server rendering dependency, explicit feature boundaries                                                                         |
| Server tier    | App-owned Go module in `server/`                                                              | Keeps the BFF, PostgreSQL store, crypto, and service orchestration in one process with no Node production runtime                                  |
| Database       | PostgreSQL 17 via `pgx/v5`, one logical database per service with `*_app` roles               | Shared HA-capable database, online backup/PITR, DB-time leases, and advisory locks for multi-replica coordination                                  |
| Auth           | Shared auth service issues opaque sessions and short-lived JWKS access tokens; app owns roles | Auth answers identity, the app answers permissions (see [Authentication](../features/authentication.md))                                           |
| Message crypto | Browser E2EE, app-managed, or plaintext explicit per send                                     | The service stores one bounded opaque envelope and never sees plaintext content in E2EE or managed modes (see [Messages](../features/messages.md)) |
| Deployment     | Multi-stage Docker with separate `prod` and `caddy` targets                                   | Production app image has Go only; Caddy image has static assets only                                                                               |
| TLS            | Cloudflare edge                                                                               | The tunnel is outbound-only; Caddy serves HTTP behind it                                                                                           |

## Browser State Ownership

Browser state follows the
[Vue state-management rules](../../agent-dev-env/rules/vue.md#4-state-management).
Feature Pinia setup stores own API-backed cross-route state: `useAuthStore`,
`useSiteStore`, `useAdminBackgroundStore`, and `useMessagesLayoutStore`. Route
page data, forms, uploads and progress, media derivative polling, speech
controllers, and sidebar UI remain component-local. Per-tab message drafts stay
in the explicit `sessionStorage` helper `client/src/lib/message-drafts.ts`. Pinia is
not a persistence layer or secret store; layout owners reset their stores and
cancel in-flight requests on unmount.

## Technology Stack

| Layer         | Technology                                        | Purpose                                                                    |
| ------------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| Frontend      | Vue 3, Vue Router, Pinia                          | Client-rendered SPA and feature state                                      |
| Build         | Vite                                              | Dev server, `/api` + `/media` proxy, production bundle                     |
| Language      | TypeScript via `typescript-native-bridge` alias   | Strict type checking with `vue-tsc`; `tsrs` backs Oxlint type-aware checks |
| Lint / Format | Oxlint, Oxfmt                                     | Type-aware linting and formatting                                          |
| App server    | Go (stdlib `net/http`)                            | HTTP BFF, PostgreSQL store, service clients, crypto, seed                  |
| Database      | PostgreSQL 17 + `pgx/v5`                          | Shared logical databases; advisory locks and DB-time fencing               |
| Styling       | Plain CSS with custom properties                  | Zero-dependency, tokenized theme                                           |
| Proxy         | Caddy                                             | Static SPA assets, `/api/*` proxy, media/speech routes, backend-only 404s  |
| Tunnel        | cloudflared                                       | Outbound-only Cloudflare Tunnel                                            |
| Testing       | Vitest + Vue Test Utils, Playwright, Go `testing` | Unit/component, E2E, and server tests                                      |
| Development   | OpenCode + Ollama                                 | AI-assisted coding with reusable skills                                    |

Exact dependency and runtime versions are owned by `package.json`/
`package-lock.json`, `server/go.mod`, and the toolkit base/template files
(see [Node runtime](node-runtime.md) and
[`web-deploy-env/README.md`](../../web-deploy-env/README.md)).

## Request Flow

1. Browser requests a SPA route; Caddy serves `/assets/*` immutably when the
   file exists and serves `/srv/app/index.html` for client-side routes (404 for
   missing assets).
2. Vue Router resolves the route; guards use `/api/auth/me` (and the preserved
   `/api/auth/session` probe) as UX. Views call their feature `api.ts` module,
   which uses `client/src/api/client.ts`.
3. Caddy routes `/api/*` through `(app_proxy)` to `app:${APP_SERVER_PORT}`.
   `/api/health` and internal health paths remain blocked at the edge.
4. The Go app server resolves the `__Host-app_session` cookie against the auth
   service into an explicit authenticated/unauthenticated/unavailable outcome
   (unavailable returns `503 auth_unavailable` on protected reads; `/api/health`,
   login, and verify skip resolution), checks the app role in `user_roles`
   (non-admin admin access returns `403 forbidden`), enforces same-origin on
   state-changing requests, and calls backend services over the backend
   network with service tokens. All `/api/*` responses carry
   `Cache-Control: no-store`.
5. The server uses one config-owned timeout set (`APP_HTTP_READ_HEADER_TIMEOUT`,
   `APP_HTTP_READ_TIMEOUT`, `APP_HTTP_WRITE_TIMEOUT`, `APP_HTTP_IDLE_TIMEOUT`)
   through `http.NewHTTPServer`, and shares `MEDIA_UPLOAD_TIMEOUT` with the
   browser as required `uploadTimeoutMs` on both admin media pages. A bounded
   parent maintenance loop removes expired prepared sends; message GC runs
   asynchronously in message-server with durable current/last run state and the
   admin UI polls status. See [configuration.md](configuration.md) and
   [messages.md](../features/messages.md).

## Development Workflow

### 1. Host Setup (one-time)

Run the setup orchestrator from the project root. This initializes submodules,
configures the host, and bootstraps both toolkits:

```bash
./setup.sh
```

The orchestrator delegates to each submodule's lifecycle scripts in dependency
order. Deployment-only hosts skip `agent-dev-env` with `./setup.sh
--deploy-only` (Compose) or `./setup.sh --k3s ...` (K3s fleet). The scripts,
their guards, and the copy-vs-symlink contract are owned by the toolkits; see
[Deployment Pipeline](deployment-pipeline.md).

### 2. Local Development

```bash
npm ci
npm run dev
```

`npm run dev` builds and starts the app-server and the configured media/auth/
message services (Go toolchain required), runs the best-effort seed child, and
starts Vite on `APP_VITE_PORT` proxying `/api` to `APP_SERVER_PORT`; local
defaults are owned by `scripts/dev-defaults.mjs`. See
[README.md](../../README.md#development) for modes and E2E isolation.

### 3. Production Deployment

```bash
./deploy.sh
```

`deploy.sh` validates bootstrap-owned `.state/compose`, starts PostgreSQL and
the active backend services, runs the shared `docker/initdb` provisioning and
standardized one-shot `seed` service before a new app release, starts the
active stack, and reconciles the host backup timer last; the opt-in multi-host
K3s + Helm path uses `web-deploy-env/scripts/k3s/*.sh` (declared by canonical
`k3s-values.yaml`) and `web-deploy-env/docs/k3s-fleet.md`. The parent route
policy is the committed `Caddyfile.app`; shared source edge routes live in the
toolkit `Caddyfile` and are filtered to selected services by the shared
renderer.
