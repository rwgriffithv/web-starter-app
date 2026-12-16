# Auth Server

- **Date:** 2026-12-11
- **Scope:** Shared identity service in `web-deploy-env/auth-server/`, deployed as the `auth` container alongside `app`, `media`, `speech`, `caddy`, and `tunnel`.

## Context

Every site deployed with this framework needs sign-in at least for admins. The
service is one small, common identity service — accounts, password login,
sessions, token issuance/revocation, basic claims (`sub`, `username`, `name`) —
reused by every project, while each app keeps its own roles and permission
checks. The auth server answers *"who is calling?"*; the app answers *"what may
they do here?"*.

The current design replaces the earlier access + rotating-refresh-token model
rather than patching it. The session is the root credential; access and
capability tokens are short-lived derived credentials. The authoritative API,
key management, and reset procedure live in
[`web-deploy-env/docs/auth-server.md`](../../web-deploy-env/docs/auth-server.md);
this record owns the app-side decisions and rationale.

**Deliberately not chosen for now:** MFA (TOTP) and passkeys (WebAuthn). They
add enrollment/recovery complexity (and, for passkeys, platform authenticator
and mobile-app support) disproportionate to this deployment framework today.
These are out-of-scope options, not planned features; the
login→token-issuance seam is where a second factor would slot in if ever
adopted.

## Design Decisions

- **Session root credential, no refresh tokens.** Login returns an opaque
  session token plus session metadata. The token is stored SHA-256-hashed at
  rest and is the only browser credential. Authentication is immediate because
  every app request resolves it against the auth service; session revocation
  kills the session and every credential derived from it.
- **Short-lived access tokens, JWKS verification.** Server-to-server callers mint
  an EdDSA (Ed25519) JWT from the current session with
  `POST /auth/api/v1/sessions/current/access-tokens`, bound to one audience and
  a scope set. Scope sets are bounded (32 per token and per client audience) so
  a derived credential cannot become an unbounded query or header payload. The
  auth service owns the private keys; verifiers fetch the public JWKS
  (`GET /auth/api/v1/jwks.json`, publicly proxied by Caddy at
  `/.well-known/jwks.json`) and validate locally. No app shares a signing
  secret.
- **Capability tokens for non-session operations.** The purpose registry binds
  exactly one audience, a strict claim-schema subset, TTL bounds, revocability,
  and optional introspection. User-initiated capabilities carry `sid`, so
  introspection also checks session liveness.
- **Clients are the contract.** Login requires a registered, enabled
  `first_party` client. Access-token minting uses the session's `client_id`, the
  client's registered audiences, and its scopes — never a caller-supplied
  identity. Service clients have their own hashed secrets and an optional
  introspection role. Management uses a separate deployment credential.
- **App-owned roles.** No role column in the auth DB — unrepresentable by
  design, so an identity leak carries no privilege information and one auth
  service can serve many apps with different role models. The app's role store
  is `user_roles(auth_sub, role)`.
- **Backend-only exposure.** Caddy 404s all public `/auth/*` except the exact
  public JWKS path. Browsers talk only to the Next app, which uses the auth
  service server-side with the session token or the shared `AUTH_API_TOKEN`
  service credential. No CORS or relying-party surface. The exposure classes
  and trade-off are owned by the
  [Service Exposure Model](../../web-deploy-env/docs/service-exposure.md).
- **Schema guard, no migration.** `PRAGMA user_version` is checked at startup;
  a fresh database initializes, and an incompatible database fails with reset
  instructions. There is no migration or compatibility shim in the app,
  bootstrap, deploy, or container lifecycle.
- **Self-initializing keys and settings.** The service creates
  `AUTH_KEY_DIR` (default `AUTH_DATA_DIR/keys`) with `0700` directories and
  `0600` files, writes key metadata atomically, and seeds missing settings from
  `.env.auth`. Backups include the key directory; restore re-hardens its
  permissions.
- **Timestamps.** Auth tables store integer Unix epoch seconds. The HTTP
  boundary maps identity/audit/session human-facing instants to ISO-8601,
  while expiry instants remain epoch seconds.

## Blueprint

- `web-deploy-env/auth-server/` — Go service (`cmd/server`,
  `internal/{access,apierr,capability,config,httpapi,jwt,keys,password,ratelimit,settings,store,token,validate}`),
  tests, built from `templates/Dockerfile.go-service` on `web-deploy-go-base`,
  default port 8082 (`AUTH_PORT`).
- `web-deploy-env/templates/docker-compose.yml` — `auth` service
  (`HOST_AUTH_DATA_DIR` → `/app/data/auth`), backend network;
  `AUTH_SERVICE_URL=http://auth:${AUTH_PORT:-8082}` for `app`.
- `web-deploy-env/templates/Caddyfile` — `handle /auth/* → 404` plus the exact
  public `/.well-known/jwks.json` route.
- `web-deploy-env/templates/.env.auth.example`, `.env.example`,
  `.env.app.example`, `.env.seed.example` — env split (`.env`, `.env.app`,
  `.env.seed`, `.env.media`, `.env.auth`, `.env.speech`). `AUTH_ISSUER` and `AUTH_KEY_DIR`
  replace the removed `AUTH_SIGNING_SECRET`.
- `web-deploy-env/scripts/{bootstrap,deploy,backup,restore}.sh` — auth data/key
  dirs (guarded, uid 1000), `AUTH_API_TOKEN` generation, missing-secret
  warnings, consistent `auth.db` + keys backup and restore.
- `web-deploy-env/.github/workflows/ci.yml` — path-filtered `auth-server` job
  (`go vet`, `go test -race`, `go build`).
- `web-deploy-env/docs/auth-server.md` — API, token model, key lifecycle,
  integration rules, and the reset runbook.
- `src/lib/auth-client.ts` — typed server-only client; `src/lib/auth.ts` — one
  `__Host-app_session` cookie + `getCurrentUser()`/`isAdmin()` (identity + app
  role); `src/lib/db.ts`/`schema.ts` — `user_roles`.
- `src/lib/initial-admin.ts`, `src/lib/media-contract.ts`,
  `src/lib/speech-contract.ts`, `scripts/seed.ts` — one-shot first-party client
  registration, account reconciliation, and media/speech capability-contract
  registration through management APIs (plus the optional active interrupt
  profile seed).
- `src/app/login/actions.ts`, `src/app/admin/*` — delegate to the auth service;
  admin pages join auth identities with app roles.
- `scripts/dev.mjs` — dev runner (`auth` mode, loopback :8082 default;
  `AUTH_PORT`).

## App-Side Session Model

- The browser holds exactly one cookie: `__Host-app_session` carrying the opaque
  session token (`httpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`).
  There is no access-token cookie and no refresh cookie.
- `getCurrentUser()` calls `GET /auth/api/v1/sessions/current` on every
  resolution (request-scoped memoization only), maps the identity to the app
  role, and returns `null` on any service rejection. Logout calls
  `DELETE /auth/api/v1/sessions/current` and always clears the cookie.
- Login passes `AUTH_CLIENT_ID` (default `app`); an unknown/disabled client is a
  configuration error surfaced as "Sign-in is not configured for this app."
- The one-shot seed registers the app's `first_party` client idempotently
  (`PUT /auth/api/v1/admin/clients/{id}`) before reconciling the admin account.
  This is a seed-time API call, not a schema write.
- `/admin/sessions` lists and revokes the signed-in admin's own sessions by
  public session ID and can revoke all other sessions. `/admin/users/{sub}/sessions`
  lists and revokes another account's sessions and signs it out everywhere.
  None of these views expose a token to browser JavaScript.
- The session probe `GET /api/auth/session` performs the current-session lookup
  and reports `{authenticated, username, isAdmin}`.
- Access tokens and capabilities are not stored in cookies by this app. The
  app mints short-lived access tokens server-side from the current session when
  needed, and capability grants for media and speech; media and speech verify
  them locally through the JWKS or optional introspection.

## Compliance

- `agent-dev-env/rules/go-standards.md` — stdlib-first, wrapped errors, context
  propagation, typed requests/responses, thin handlers, table-driven tests,
  `-race`.
- [`rules/typescript-nextjs.md`](../../rules/typescript-nextjs.md) — server-first
  actions, strict typing, structured errors, no `any`; DB/client access
  server-only.
- `agent-dev-env/rules/env-standards.md` — `.env.auth` ownership,
  bootstrap-generated secrets (idempotent, never overwritten), empty=unset,
  templates only.
- `agent-dev-env/rules/database-standards.md` — `STRICT` snake_case schema, one
  row→domain mapper, parameterized queries, WAL pragmas, integer timestamps,
  schema guard, `.backup` of every DB.
- `agent-dev-env/rules/container-standards.md` — non-root `developer`, slim base
  image, read-only root, dropped caps, backend-only network, no baked secrets.
- `agent-dev-env/rules/seeding-standards.md` and `migration-standards.md` — first
  account/client initialization is a one-shot, idempotent seed job from the app
  image, not a migration. Auth data is written only through the management API;
  the app-owned role is written through the app's own data layer. No
  migration/compat logic runs in app, bootstrap, deploy, or containers.
- `agent-dev-env/rules/scripting-standards.md` — strict-mode ShellCheck-clean
  scripts.
- `agent-dev-env/rules/client-ip-standards.md` — only `CF-Connecting-IP` is
  trusted at the edge; `X-Forwarded-For` is never used, and backend-only
  services accept `X-Client-IP` only from a private peer.
- `agent-dev-env/rules/documentation-standards.md` — Quick Start first in the
  service doc, host-vs-container clarity, single source per topic (service doc
  owns the API; this doc owns app-side decisions).

## Breaking Change From the Refresh-Token Model

The redesign is forward-only and breaking:

- `refresh_tokens`, `revoked_tokens`, and `users.token_version` are removed;
  sessions and access tokens replace them.
- An old auth database fails the `user_version` guard at startup. The operator
  follows the reset runbook in the service doc (stop auth, remove/replace the
  auth database and key directory, start auth), then reruns the app seed and
  signs every user in again.
- App-owned `user_roles` rows are keyed by `auth_sub`. A reset creates new
  `sub` values, so old role rows are orphaned and must be deleted or re-granted
  after accounts are recreated. They grant nothing to a new identity.
- `AUTH_SIGNING_SECRET` and refresh-token settings are gone from templates and
  scripts; `AUTH_ISSUER` and `AUTH_KEY_DIR` are added. There is no alias or
  fallback for old keys.
