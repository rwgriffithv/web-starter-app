# Project Agent Instructions

This file routes agents to the authoritative documentation. Do not duplicate
setup, command, or deployment details here — they drift. Read the source.

## Project Purpose

A production-ready Vue 3 + Vite SPA starter web application with an admin
dashboard, an app-owned Go HTTP/PostgreSQL server (`server/`), shared Go auth,
media, speech, and message services, and Docker-based deployment via Cloudflare
Tunnel + Caddy (with an opt-in K3s + Helm fleet path for multiple home hosts).

## Start Here

| Need                                                                       | Read                                                                                                                                                                                            |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setup, commands, testing, deployment, customization                        | [`README.md`](README.md)                                                                                                                                                                        |
| Node runtime pins, Debian bases, and the TypeScript/Oxc toolchain boundary | [`docs/architecture/node-runtime.md`](docs/architecture/node-runtime.md)                                                                                                                        |
| First-account initialization and seed-job procedure                        | [`docs/architecture/auth-initialization.md`](docs/architecture/auth-initialization.md)                                                                                                          |
| Vue/Go application structure and API boundary                              | [`docs/architecture/overview.md`](docs/architecture/overview.md), [`docs/architecture/api-parity-inventory.md`](docs/architecture/api-parity-inventory.md)                                      |
| App server logging contract and `LOG_LEVEL`                                | [`docs/architecture/logging.md`](docs/architecture/logging.md)                                                                                                                                  |
| Project-specific rules (architecture, framework conventions)               | [`rules/client-assets.md`](rules/client-assets.md), [`rules/typescript-vue.md`](rules/typescript-vue.md); shared-rule loading in [`agent-dev-env/rules/rules.md`](agent-dev-env/rules/rules.md) |
| Deployment infrastructure authority                                        | [`web-deploy-env/README.md`](web-deploy-env/README.md), [`web-deploy-env/docs/app-service-contract.md`](web-deploy-env/docs/app-service-contract.md), and its `docs/`                           |
| Agent tooling and shared engineering rules                                 | [`agent-dev-env/README.md`](agent-dev-env/README.md)                                                                                                                                            |

## Project Rules

| Rule                                         | Scope                                                                                                       |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [client-assets.md](rules/client-assets.md)   | Parent SPA and service-owned browser asset ownership, serving, and add-asset boundary                       |
| [typescript-vue.md](rules/typescript-vue.md) | Parent Vue/Vite layout, feature/import boundaries, state/routing, API boundary, server and test conventions |

Shared engineering rules and the loading policy are owned by
[`agent-dev-env/rules/rules.md`](agent-dev-env/rules/rules.md).

## Architecture Invariants

These are the constraints an agent must not violate; the linked docs explain
the details.

- **Vue 3 + Vite SPA over a Go app server.** The browser application is a
  client-rendered Vue 3 SPA (`client/`, source in `client/src/`) with SPA
  tooling configs under `client/`. Server data and mutations cross `/api/*` to
  the Go `server/` app; there is no Node production runtime.
- **TypeScript strict mode, no `any`.** Validate external payloads and API
  responses at the boundary; keep Vue views thin and shared/domain logic pure.
- **PostgreSQL is server-only** (`server/internal/store/`, `pgx/v5`). Each service
  owns one logical database and current-shape schema; PostgreSQL data, DSNs,
  and database code never enter `client/src/` or ship server secrets to the browser.
- **The auth service owns identities and credentials; this app owns roles.**
  Store assignments in `user_roles(auth_sub, role)` and authorize with the
  server-side admin check in `server/internal/http`. Client router guards are
  UX only; APIs enforce authentication and admin role authoritatively.
- **Never trust client-supplied identity headers.** The trust model is
  [`web-deploy-env/docs/client-ip.md`](web-deploy-env/docs/client-ip.md);
  `CF-Connecting-IP` is the only trusted edge header, and `X-Forwarded-For` is
  never trusted.
- **Browser API modules** live in `client/src/features/<domain>/api.ts` and use
  `client/src/api/client.ts` as the sole fetch/envelope boundary. Go HTTP handlers
  live in `server/internal/http/`; action routes return the standard
  `{ success, data?, error? }` envelope and re-check authorization. Preserved
  route shapes are listed in
  [`docs/architecture/api-parity-inventory.md`](docs/architecture/api-parity-inventory.md).
- **Node and Go versions have single owners.** `.nvmrc`, `package.json`,
  `package-lock.json`, and the `web-deploy-env` Node base agree; the TypeScript
  package is the parent-owned `typescript-native-bridge` alias with `tsrs`
  backing Oxlint type-aware checks (see
  [`docs/architecture/node-runtime.md`](docs/architecture/node-runtime.md)).
  The Go app server version is pinned in `server/go.mod` and agrees with the
  toolkit Go base/templates. Run `npm run check:node` and
  `npm run check:toolchain`; do not add a legacy framework, linter, or compiler
  fallback.
- **The Go app server image follows the stack-neutral contract.** The `prod`
  image runs on the toolkit Go base with `/app/start`, `/app/healthcheck`, and
  `/app/seed`; the Caddy image has only Caddy plus baked static assets. Use the
  Go standard library and existing repository patterns.
- **Local toolkit images are `:latest` only.** Do not add image version tags or
  a release process. After pulling submodule updates, run the bootstraps with
  `--force` so Dockerfile changes are applied.
- **Service tokens and signing secrets stay server-side.** The media, auth,
  speech, and message management APIs are backend-only; Caddy does not expose
  them, and speech recognition/synthesis routes remain capability-gated. The
  app-only `MESSAGE_CONTENT_KEY` is forwarded only to the app service.
- **Service logs follow the shared logging standard.** The Go app server emits
  structured JSON through Go `slog` and validates `LOG_LEVEL`; concrete events
  and privacy rules are in
  [`docs/architecture/logging.md`](docs/architecture/logging.md).
- **No migration, version-safety, or compatibility logic in the app lifecycle.**
  Breaking schema, API, and data changes are normal and encouraged when they
  improve design; record them and update everything to the current shape
  (`agent-dev-env/rules/migration.md`). Schema resets use the guarded
  `deploy.sh --reset-schemas <list>` / `k3s/deploy.sh --reset-schemas <list>`
  owner, never runtime migration code. Idempotent first-account initialization
  from env is a one-shot job governed by `agent-dev-env/rules/seeding.md`, not a
  migration.

## Submodules

- `agent-dev-env/` — agentic development toolkit (skills, rules, devcontainer).
- `web-deploy-env/` — deployment infrastructure (templates, scripts, Go
  services).

Change submodule-owned files in their repository, not from the parent docs
alone. The parent `README.md` documents the bootstrap order.
