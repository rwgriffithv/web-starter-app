# Authentication

- **Date:** 2026-12-29
- **Scope:** Login flow, session cookie, and access control via the shared auth service

## Design Decision: Shared Auth Server, App-Owned Roles

Authentication is provided by the **auth service** in
`web-deploy-env/services/auth-server/` (see
[web-deploy-env/docs/auth-server.md](../../web-deploy-env/docs/auth-server.md)).
This app does not store passwords or sign session cookies.

| Owner           | Responsibility                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Auth server** | Accounts, password verification, login, opaque sessions, short-lived access/capability tokens, key rotation, revocation                 |
| **This app**    | Role definitions, `user_roles(auth_sub, role)` assignments, every permission check, service-token calls, and the browser session cookie |

The auth server answers _“who is calling?”_; this app answers _“what may they
do here?”_.

## How Authentication Works

### Session cookie

Login returns `{sessionToken, session, user}`. The session token is opaque and
is the **root credential**; there is no refresh token. The Go app server stores
it in one cookie:

- `__Host-app_session` — the opaque session token, read on every `/api/*`
  request.

The `__Host-` prefix requires `Secure`, `Path=/`, and no `Domain`, preventing a
subdomain from setting the cookie. It is `HttpOnly` and `SameSite=Lax`, with
`Max-Age` derived from the session absolute expiry. Tokens never reach browser
JavaScript.

The Go server resolves the cookie with
`GET /auth/api/v1/sessions/current` on resolution (request-scoped only), so
revocation and expiry take effect immediately. The same lookup refreshes the
session’s idle expiry. There is no app-side signing secret and no refresh
rotation. Logout calls `DELETE /auth/api/v1/sessions/current` and clears the
cookie even when the service call fails.

Session resolution is three-state: authenticated, unauthenticated, or
unavailable. A missing cookie, or an authoritative auth `401`, is
unauthenticated; non-401 auth errors, transport/timeout errors, malformed
responses, local role-store failures, or missing resolution context are
unavailable. Protected/admin routes return envelope
`503 {success:false,error:"auth_unavailable"}` and `/api/site/speech` does the
same; `/api/speech/capability` keeps its plain error body
`503 {"error":"auth_unavailable"}` without minting. `/api/health`,
`POST /api/auth/login`, and `POST /api/auth/verify` skip resolution; logout stays
best-effort and clears the cookie during an outage. `GET /api/auth/me` stays
`{success:true,data:{user}}`/`{user:null}` normally and returns the envelope
503 during an outage; `GET /api/auth/session` returns raw
`{authenticated,...}` normally and the envelope 503 during an outage.
Authenticated non-admins hitting admin routes receive
`403 {success:false,error:"forbidden"}`.

In the browser, the auth store tracks `user`, `loaded`, `loading`,
`unavailable`, `inflight`, and monotonic `epoch`. Only an explicit `401` or an
authoritative `200 {user:null}` clears a known user; all indeterminate failures
preserve it, mark unavailable, and show a non-blocking banner with retry. A
mid-session `503 auth_unavailable` anywhere in the shared API client invokes
one registered `markUnavailable()` hook without an import cycle. Stale refresh
completions from an older epoch are ignored; ambiguous login failure clears the
prior user until an authoritative refresh. `/auth-unavailable` has a Retry
action and preserves only a validated internal `redirect` query (shared
sanitizer rejects `//`, backslashes, controls, `/login`, `/auth-unavailable`).
Admin routes redirect unavailable signed-out users to
`/auth-unavailable?redirect=...`, while a preserved known admin may still
render with the degraded notice.

Session TTLs, password policy, and rate limits are owned by the auth server; its
documentation is the source of truth. The app reads auth config for the
password minimum displayed in the create-user form.

### Roles

- `user_roles(auth_sub, role)` in the app PostgreSQL database is the only role
  store. Roles are `admin` and `guest` (default when no row exists).
- The router guard in `client/src/app/router.ts` checks `/api/auth/me` (using the
  session) before entering `/admin/**`; `/login` redirects admins to `/admin`.
  The Go HTTP layer independently enforces `admin` on every admin endpoint.
- **First-party client and first admin (one-shot seed job):** production runs
  `app-server seed` through the app image `/app/seed` entrypoint after present
  backend services are healthy and before the new app release starts
  (`web-deploy-env/scripts/deploy.sh` → Compose `seed` service). The Go seed
  registers the app’s first-party client only if absent via
  `PUT /auth/api/v1/admin/clients/{AUTH_CLIENT_ID}` (`AUTH_CLIENT_ID` defaults
  to `app`; login rejects an unregistered client). Existing clients are left
  untouched; differences log a warning. It then reconciles the configured
  account: creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in
  `.env.seed` and grants `admin` if auth has no accounts; otherwise enforces the
  password through the auth service’s idempotent reset and ensures the app
  role. An inactive account has its password enforced before reactivation; a
  banned or soft-deleted account fails with instructions. The seed service
  loads `.env.app` + `.env.seed`; `app-server serve` loads only `.env.app` and
  never receives the password.
- Local `npm run dev` runs `app-server seed --best-effort` as a separate child
  with `.env.seed` plus dev defaults, logging per-stage warnings and continuing
  on failure. The long-running server never seeds. An empty `ADMIN_PASSWORD`
  skips only account reconciliation; client/contract registration still runs. A
  missing `ADMIN_USERNAME` outside development fails closed. See
  [auth-initialization.md](../architecture/auth-initialization.md).
- **Verification demo (generic account token):** on `/admin/users` an admin can
  mint a one-time verification link per user (auth purpose `verify`, 1 hour).
  `/verify?token=…` renders a confirm form; submitting it posts the token to
  the app server, which calls
  `POST /auth/api/v1/admin/account-tokens/confirm` (consumes it once and returns
  the identity) and upserts `verified_identities` (shown as a `verified`
  badge). Confirmation is at-most-once: if the local write fails after the
  token is consumed, the token cannot be retried and the user is shown a
  generic message to request a new link. The token travels in the URL by
  design; the 1-hour TTL and single use bound exposure.
- Admin views read identities from the auth management API through the Go
  server and join them with `user_roles` for badges/counts.
- **Display names and message labels (`/messages/settings`):** auth remains
  the display-name source of truth. Signed-in users update their own display
  name through `PATCH /auth/api/v1/me` (10 s timeout) with the client IP
  forwarded for auth rate limits; trimmed name must be 1–128 UTF-8 bytes.
  Message views resolve sender/recipient labels from auth at read time and
  join local roles for an admin badge; the message service keeps only a
  bounded sender display-name snapshot for notification context.
- **User management (`/admin/users`, admin role only):** admins create accounts
  (username, name, password; role defaults to `guest`, selectable `admin`),
  remove accounts, ban/unban, and open per-user sessions. Every server mutation
  re-checks admin role; removing yourself or the last **usable** admin is
  refused (the guard resolves local admin rows against live auth identities and
  ignores deleted/inactive/banned accounts; removals and bans are serialized
  across app replicas with a PostgreSQL advisory-lock + DB-time fencing lease,
  bounded to a 15 s hold budget with 3 s auth lookup timeouts and post-mutation
  confirmation, and local role/verification cleanup re-checks the fencing
  token). Removal is a soft
  delete that revokes sessions and keeps the username reserved;
  `/admin/users/deleted` offers **Delete permanently**. Bans are timed only
  (1 hour/24 hours/7 days/30 days) and revoke sessions immediately.
- **Sessions (`/admin/sessions` and `/admin/users/:sub/sessions`, admin role
  only):** list own or another account’s active sessions through auth session
  APIs, revoke one, revoke other sessions, or sign out a user everywhere. The
  session probe `GET /api/auth/session` returns `{authenticated, username,
  isAdmin}` without exposing tokens.

### Access and capability tokens

The browser authenticates with the opaque session cookie; it never reads it.
Access tokens (short-lived EdDSA JWTs bound to audience/scope/session) and
capability tokens (short-lived operation-scoped grants) are issued by auth.

- **Access tokens never reach browser JavaScript.** The Go auth client can
  exchange a session for an audience-scoped access token for backend features.
- **Capabilities are browser-delivered bearer grants** for one operation. Media
  reads use `?cap=<jwt>` and capability uploads use `Authorization: Upload <jwt>
  on the media chunk-upload routes (scoped to asset/reference/namespace/upload
  and bound to one upload session by `jti`). Speech uses
  `POST /api/speech/capability`to mint`speech_stt`, `speech_interrupt`,
  optional `speech_tts`, and optional request-scoped `speech_phrases`; the
  service-owned speech client presents them to `/speech/recognition`and`/speech/synthesis`. Capabilities are never stored in cookies by this app.
- Media code never imports access-token minting; media-server rejects access
  tokens as capabilities. Speech management code stays server-only and never
  exposes `SPEECH_API_TOKEN` to the browser.
- Message capabilities (`message_box`, `message_send`, `message_notifications`,
  `message_group_manage`, `message_moderation` at contract revision 3) are
  minted and used entirely server-side; the app registers no browser message
  capability route. `MESSAGE_API_TOKEN`, `MESSAGE_CURSOR_KEY`, and
  `MESSAGE_CONTENT_KEY` stay server-side.

The media contract is fetched and validated by the Go seed
(`server/internal/seed/` / `server/internal/media/`), failing closed on
media-owned drift and unioning this app into the purpose minter set. Speech
uses the same contract-registration pattern; the app owns only the active
interrupt profile in `site_config`. Message contract registration is described
in [messages.md](messages.md) and
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#purpose-registration).

## Login Flow

```text
LoginView submits username + password (client/src/features/auth/views/LoginView.vue)
  │  POST /api/auth/login via client/src/api/client.ts
  ▼
Go app server handler (server/internal/http/core_routes.go)
    ├─ authClient.Login(identifier, password, AUTH_CLIENT_ID, clientIp)
    │     →  POST auth:${AUTH_PORT}/auth/api/v1/sessions
    │     ├─ 401 invalid_client → "Sign-in is not configured for this app…"
    │     ├─ 401 other          → "Invalid username or password."
    │     ├─ 403 account_banned → "This account is banned…" (with expiry)
    │     ├─ 403 other          → "This account is disabled."
    │     └─ 429                → "Too many sign-in attempts…"
    ├─ set __Host-app_session cookie (HttpOnly, Secure, SameSite=Lax)
    └─ return { redirect: "/admin" for admins, "/" otherwise }

Router guard: /admin/** requires admin via /api/auth/me
Logout: POST /api/auth/logout → DELETE /auth/api/v1/sessions/current + clear cookie
```

## Same-Origin API Checks

The Go HTTP middleware rejects state-changing requests (`POST`, `PUT`, `PATCH`,
`DELETE`) with a foreign `Origin`. The check compares the browser’s `Origin`
host to the request public host from `X-Forwarded-Host` first, then `Host`; the
scheme is ignored because Cloudflare terminates TLS and Caddy forwards HTTP.
Caddy sets `X-Forwarded-Host` from `Host` and discards client values; see
[`web-deploy-env/docs/client-ip.md`](../../web-deploy-env/docs/client-ip.md).
A missing `Origin` is allowed for non-browser clients, and a foreign, `null`, or
hostless Origin is rejected. Rejection logs strip control characters and clamp
lengths; cookies, bodies, and query strings are never logged. This is CSRF
defense only; authorization still comes from the session cookie and role
check.

Client IP resolution trusts `CF-Connecting-IP` only when the direct socket peer
is loopback/private, validates it as an IP literal, and never reads
`X-Forwarded-For` or inbound `X-Client-IP`. Outbound backend calls assert
`X-Client-IP` server-side only.

## Files Involved

| File                                                     | Role                                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `server/internal/clients/auth.go`                        | Server-only auth service client (login, session, logout, management, capability minting)   |
| `server/internal/auth/`                                  | App session-cookie and same-origin/CSRF helpers                                            |
| `server/internal/store/roles.go`                         | PostgreSQL `user_roles` and `verified_identities` queries                                  |
| `server/internal/http/core_routes.go`, `admin_routes.go` | Login/logout/session/verify, users/sessions/auth-settings endpoints                        |
| `server/internal/seed/`                                  | Client registration, admin reconciliation, contract registration, active interrupt profile |
| `client/src/features/auth/`                              | Login/verify/admin users/sessions/auth views, API module, and auth Pinia store             |
| `client/src/app/router.ts`                               | Centralized route guard and `/login` admin redirect                                        |
| `client/src/api/client.ts`                               | Sole browser fetch/envelope boundary                                                       |
| `web-deploy-env/services/auth-server/`                   | Accounts, passwords, sessions, keys, tokens (submodule)                                    |

## Admin Credentials

The admin account is configured by `ADMIN_USERNAME`/`ADMIN_PASSWORD` in
`.env.seed` (the local E2E/default fallback is `admin`/`admin-password`) and is
enforced by the one-shot seed job in production or the separate best-effort
seed child in local dev. There are no demo guest accounts; create additional
accounts from `/admin/users` or via the auth management API.

## Known Limits & Design Boundaries

| Issue             | Current state                                                                                                      | Recommendation                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| MFA / passkeys    | Deliberately out of scope; see auth-service design boundaries                                                      | Revisit only with explicit direction                                 |
| No refresh token  | Expired session requires signing in again                                                                          | Adjust auth session TTL settings; do not add app-held refresh tokens |
| CSRF              | Same-origin `Origin` check on all `/api/*` mutations, `SameSite=Lax` `__Host-` cookie, and server-side role checks | Keep the Origin check on any new cookie-authenticated mutation       |
| Account lifecycle | Accounts are managed via auth management API/admin UI; no public sign-up                                           | Keep unless product needs self-registration                          |

Auth account bans remain separate from message-service messaging bans. See
[messages.md](messages.md) and
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).
Breaking auth or message contract/data changes require a destructive reset, not
a migration; see
[auth-initialization.md](../architecture/auth-initialization.md#destructive-auth-datacontract-reset-and-e2ee-cleanup)
and [`web-deploy-env/docs/auth-server.md`](../../web-deploy-env/docs/auth-server.md).
