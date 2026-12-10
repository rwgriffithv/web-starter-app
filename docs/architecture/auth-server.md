# Auth Server

- **Date:** 2026-12-06
- **Scope:** Shared identity service in `web-deploy-env/auth-server/`, deployed as the `auth` container alongside `app`, `media`, `caddy`, and `tunnel`. Plan: `docs/tmp/PLAN-auth-server.md`.

## Context

Every site deployed with this framework needs sign-in at least for admins. Until now each app carried its own copy of the demo pattern (a `users` table with scrypt hashes plus an HMAC-signed cookie in `src/lib/auth.ts`), which duplicates credential storage per project and cannot offer central revocation. The media-server extraction proved the shape for a shared service; auth follows it.

The goal is one small, common identity service — accounts, password login, token issuance/refresh/revocation, basic claims (`sub`, `username`, `name`) — reused by every project, while each app keeps its own roles and permission checks. The auth server answers *"who is calling?"*; the app answers *"what may they do here?"*.

**Deliberately not chosen for now:** MFA (TOTP) and passkeys (WebAuthn) are out of scope in this design — future support remains an option, not a promise. Both are more advanced features — passkeys need browser/platform authenticator support and a mobile-app story for a coherent experience, and both add enrollment/recovery complexity disproportionate to this deployment framework today. Recorded as not-chosen options in `web-deploy-env/TODO.md`; the login→token-issuance seam is where a second factor would slot in if ever adopted.

## Design Decisions

- **Shared microservice + thin typed client** (mirrors `media-server`/`media-client.ts`): the service lives in `web-deploy-env`, not a third submodule, because it is coupled to deployment assets (compose mounts, Caddy block, backup, base image). At runtime the app consumes it over HTTP only via server-only `src/lib/auth-client.ts`; the app-side auth state is the `user_roles(auth_sub, role)` table, the `verified_identities` table used by the one-time verification demo (`/verify`), plus the two session cookies. (Dev/offline database manipulation is operator tooling outside the application lifecycle; the service provides no guarantees about databases written outside its API.)
- **Access + rotating refresh tokens:** access tokens are HMAC-signed claims (default 8h) carrying a `token_version` snapshot; refresh tokens are opaque, SHA-256-hashed at rest, rotate on every use, and revoke their whole family on reuse. Revocation (password reset/change, admin revoke, deactivation, soft-delete) is immediate because validation re-checks account state and version in the auth DB — unlike a purely stateless JWT, and without sharing the signing secret with apps (they validate via `/me` or `/introspect`).
- **Backend-only exposure:** Caddy 404s all public `/auth/*`; browsers talk only to the Next app, which proxies login/refresh/logout server-side (the media upload-grant pattern) with the shared `AUTH_API_TOKEN` service token. Smallest attack surface; no CORS/RP-origin surface.
- **App-owned roles:** no role column in the auth DB — unrepresentable by design, so an identity leak carries no privilege information and one auth service can serve many apps with different role models.
- ~~**No runtime settings store (unlike media):**~~ superseded by the Addendum below — TTLs, password policy, and login limits are now DB-backed runtime settings (env seeds first boot only), editable from Admin → Auth. Already-issued tokens keep their baked-in lifetimes.
- **Forward-only breaking change:** the old `users` table and `SESSION_SECRET` are gone with no migration shim in the lifecycle (per `migration-standards.md`); operators recreate accounts through the auth management API.

## Blueprint

- `web-deploy-env/auth-server/` — Go service (`cmd/server`, `internal/{config,db,password,token,access,settings,ratelimit,httpapi,validate}`), tests, built from `templates/Dockerfile.go-service` on `web-deploy-go-base`, default port 8082 (`AUTH_PORT`).
- `web-deploy-env/templates/docker-compose.yml` — `auth` service (`HOST_AUTH_DATA_DIR` → `/app/data/auth`), backend network; `AUTH_SERVICE_URL=http://auth:${AUTH_PORT:-8082}` for `app`.
- `web-deploy-env/templates/Caddyfile` — `handle /auth/* → 404`.
- `web-deploy-env/templates/.env.auth.example`, `.env.example`, `.env.app.example` — env split (`.env`, `.env.app`, `.env.media`, `.env.auth`).
- `web-deploy-env/scripts/{bootstrap,deploy,backup,restore}.sh` — auth data dir (guarded, uid 1000), `AUTH_API_TOKEN`/`AUTH_SIGNING_SECRET` generation, missing-secret warnings, consistent `auth.db` backup and restore.
- `web-deploy-env/.github/workflows/ci.yml` — path-filtered `auth-server` job (`go vet`, `go test -race`, `go build`).
- `web-deploy-env/docs/auth-server.md` — API, token model, integration rules, and the rationale for not choosing MFA/passkeys/JWT-OIDC in this design.
- `src/lib/auth-client.ts` — typed server-only client; `src/lib/auth.ts` — cookies + `getCurrentUser()`/`isAdmin()` (identity + app role); `src/lib/db.ts`/`schema.ts` — `user_roles`.
- `src/app/login/actions.ts`, `src/app/admin/{page,users/page}.tsx` — delegate to the auth service; admin pages join auth identities with app roles.
- `scripts/dev.mjs` — dev runner (`auth` mode, loopback :8082 default; `AUTH_PORT`).

## Compliance

- [`rules/typescript-nextjs.md`](../../rules/typescript-nextjs.md) — server-first actions, strict typing, structured errors, no `any`; DB/client access server-only.
- `agent-dev-env/rules/env-standards.md` — `.env.auth` ownership, bootstrap-generated secrets (idempotent, never overwritten), empty=unset, templates only.
- `agent-dev-env/rules/database-standards.md` — `STRICT` snake_case schema, one row→domain mapper, parameterized queries, WAL pragmas, `.backup` of every DB.
- `agent-dev-env/rules/container-standards.md` — non-root `developer`, slim base image, read-only root, dropped caps, backend-only network, no baked secrets.
- `agent-dev-env/rules/seeding-standards.md` and `migration-standards.md` — first-account initialization is a one-shot, idempotent seed job from the app image, not a migration. Auth data is written only through the management API; the app-owned role is written through the app's own data layer. No migration/compat logic runs in app, bootstrap, deploy, or containers.
- `agent-dev-env/rules/scripting-standards.md` — strict-mode ShellCheck-clean scripts.
- `agent-dev-env/rules/documentation-standards.md` — Quick Start first in the service doc, host-vs-container clarity, single source per topic (service doc owns API; this doc owns the app-side decision).

## Addendum — Tier 1/2 + proper token revocation (2026-12-06)

The service API has since grown (see `web-deploy-env/docs/auth-server.md` for the authoritative reference; this section records only the app-side decisions):

- **Sessions:** management + self-service list/revoke of refresh families. Access tokens are family-bound (`fam` claim required — newest format only, no unbound-token grace, per migration-standards.md), so session revocation and logout kill that session's access tokens immediately.
- **Revocation granularities stay separate:** single-token `jti` denylist, per-session family revocation, and global `token_version` bump are three operations — revoking one session never signs the user out elsewhere by side effect.
- **Account lifecycle:** restore/purge of soft-deleted users, paginated/searchable user list with totals, `GET /config` policy discovery (this app's create form consumes it), password-reset tokens (delivery is the app's job — inbox/email/support channel), self-service `PATCH /me`, an audit event log, and **runtime settings** (env-seeded, DB-authoritative like media; editable from this app's Admin → Auth page). This starter's UI wires create/remove (admin-only, default role `guest`), timed ban + unban on the users page (distinct from removal; refresh chains survive the ban), paginated listing, config-driven password policy, `POST /api/auth/refresh`, the `GET /api/auth/session` probe, and session list/revoke on `/admin/sessions`; the reset-token UI remains an app choice built on the service APIs.
- **Authenticated mutation limits:** `change-password` is bounded per IP and by failed current-password proofs per account (failures audited, a correct password clears the account bucket); `PATCH /me` and `revoke` share a lower-priority per-IP/per-account volume bucket. All four are runtime settings editable from Admin → Auth and return `429` with `Retry-After`.
- **App-defined effects are at-most-once:** the starter's `/verify` flow consumes the token at the auth service before writing its local badge. If that local write fails, the app owns the failure: log it, present a generic error, and direct the user to request a new link. The local upsert makes a *successful* confirmation idempotent; it does not make the consumed token replayable.
- **Identity is username-only:** `username` (unique, case-insensitive; email-shaped values allowed and used as-is) is the sole login identifier. There is no email field in the identity model — delivery channels (inbox, email forwarding, etc.) belong to apps and a future message service, not to auth. Roles remain app-owned (`admin`/`guest` in `user_roles`).
