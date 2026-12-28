# Authentication

- **Date:** 2026-12-19
- **Scope:** Login flow, session cookie, and access control — via the shared auth service

## Design Decision: Shared Auth Server, App-Owned Roles

Authentication is provided by the **auth service** in `web-deploy-env/auth-server/` (see [web-deploy-env/docs/auth-server.md](../../web-deploy-env/docs/auth-server.md) for the service itself). This app does not store passwords or sign session cookies.

The boundary is deliberate:

| Owner | Responsibility |
|---|---|
| **Auth server** | Accounts, password verification, login, opaque sessions, short-lived access/capability tokens, key rotation, revocation — see [web-deploy-env/docs/auth-server.md](../../web-deploy-env/docs/auth-server.md) |
| **This app** | Role definitions, `user_roles(auth_sub, role)` assignments, every permission check (`isAdmin()`, upload limits, speech capability/profile checks, …), and the browser session cookie |

The auth server answers *"who is calling?"*; this app answers *"what may they do here?"*.

## How Authentication Works

### Session cookie (this app)

Login returns `{sessionToken, session, user}`. The session token is opaque and is the **root credential**; there is no refresh token. This app stores it in one cookie:

- `__Host-app_session` — the opaque session token, read on every request.

The `__Host-` prefix requires `Secure`, `Path=/`, and no `Domain`, and prevents a
subdomain from setting the cookie. It is `httpOnly` and `SameSite=Lax`, with
`Max-Age` derived from the session's absolute expiry. Tokens never reach client
JavaScript.

`getCurrentUser()` calls `GET /auth/api/v1/sessions/current` on every resolution
(request-scoped memoization only), so revocation and expiry take effect
immediately. The same lookup refreshes the session's idle expiry. There is no
app-side signing secret and no refresh rotation: sessions end at their idle or
absolute TTL, and the user signs in again.

Logout calls `DELETE /auth/api/v1/sessions/current` and then clears the cookie;
a failed service call still clears the local cookie.

Session TTLs, password policy, and rate limits are the auth server's; its
documentation is the source of truth. The app reads `GET /config`
for the password minimum and displays it in the create-user form.

### Roles (this app)

- `user_roles(auth_sub, role)` in the app database is the only role store. Roles are `admin` (privileged) and `guest` (the default); a missing row means `guest`.
- **First-party client and first admin (one-shot seed job):** production runs `dist/scripts/seed.js` from the app image after the present backend services are healthy and before the new app release starts (`web-deploy-env/scripts/deploy.sh` → `docker compose --profile seed run --rm seed`). The job registers the present services' capability contracts (the message contract is revision 3 with five purposes) and reuses `src/lib/initial-admin.ts`. It first registers this app's first-party client only if it is absent, using `PUT /auth/api/v1/admin/clients/{AUTH_CLIENT_ID}` (`AUTH_CLIENT_ID` defaults to `app`; login rejects an unregistered client). An existing client is left untouched, so operator-managed enablement, audiences, and scopes survive redeploys; a warning is logged when the seed's expected values differ. It then reconciles the configured account: if the auth service has no accounts, it creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.seed` and grants it the `admin` role. If the env username already exists, it enforces the password through the auth service's idempotent reset and then ensures the role; an inactive account has its password enforced and is only then reactivated. A ban revokes sessions, so reactivation does not revive old credentials. A banned or soft-deleted account fails with instructions instead of being restored. The seed service loads `.env.app` plus `.env.seed`; the long-running app loads only `.env.app` and never receives the password. `npm run dev` keeps a dev-only startup fallback (`src/instrumentation.ts`), so local work needs no separate job. An empty `ADMIN_PASSWORD` skips only account reconciliation and logs one warning; client and contract registration still run. A missing `ADMIN_USERNAME` outside development fails closed, even when the password is also empty.
- `getCurrentUser()` returns the auth identity plus this app's role; `isAdmin()` checks `role === "admin"`.
- **Verification demo (generic account token):** on `/admin/users` an admin can mint a one-time verification link per user (auth purpose `verify`, 1 hour). `/verify?token=…` renders a confirm form; submitting it posts the token server-side to `POST /auth/api/v1/admin/account-tokens/confirm`, which consumes it once and returns the identity; the app then upserts `verified_identities` (shown as a `verified` badge). The effect is an upsert only so that a successful confirmation is idempotent. Confirmation is deliberately at-most-once: if the app's local write fails after the token is consumed, that token cannot be retried, and the app must log the failure and show a generic message telling the user to request a new verification link. The token travels in the URL (browser history) by design of link-based flows; the 1-hour TTL and single use bound the exposure.
- Admin pages read identities from the auth service (management API) and join them with `user_roles` for badges/counts.
- **Display names and message labels (`/messages/settings`):** Auth remains the identity and display-name source of truth. Signed-in users can update their own display name through the self-service message settings form, which calls `PATCH /auth/api/v1/me` from a Server Action (10 s timeout) and forwards the client IP via `forwardedClientIp()` for auth's per-IP and per-account mutation rate limits. The trimmed name must be 1–128 UTF-8 bytes, matching auth's limit. Message pages resolve current sender/recipient labels from auth at render time and join local `user_roles` for a display-time Admin badge on live identities; the message service keeps only an internal bounded sender display-name snapshot for notification context and never exposes it as normal Message JSON. See [messages.md](messages.md).
- **User management (`/admin/users`, admin role only):** admins can create accounts (username, name, password; role defaults to `guest`, selectable `admin`), remove accounts, ban/unban them, and open a per-user sessions view. Server Actions re-check `isAdmin()` on every call; removing your own account or the last **usable** admin is refused (the guard resolves the local admin rows against the live auth service and does not count deleted, inactive, or currently banned accounts; app-initiated removals are serialized in-process, and an out-of-band management-API deletion can still race). Disabled self-removal/self-ban controls show an inline explanation, and any Server Action refusal is rendered next to the button. Removal is a soft delete that revokes sessions and **keeps the username reserved**; `/admin/users/deleted` lists tombstones and offers **Delete permanently**, which frees the username for a new account. Everyone else gets the default `guest` role — they can sign in but never reach `/admin`. The listing is paginated (20/page via `?page=`), and bans are timed only (1 hour/24 hours/7 days/30 days): a ban revokes the account's sessions immediately, sign-in answers "This account is banned…", and the ban lifts on its own when it expires. The create form's password minimum comes from `GET /config`.
- **Sessions (`/admin/sessions`, admin role only):** lists the signed-in admin's active sessions via `GET /auth/api/v1/sessions` (paginated, 20 per page via `?page=`), with public session ID, client, created, last seen, idle/absolute expiry, and a current marker. Revoking one calls `DELETE /auth/api/v1/sessions/{id}`; **Sign out other sessions** calls `POST /auth/api/v1/sessions/revoke-others`. A client panel probes `GET /api/auth/session` (`{authenticated, username, isAdmin}`) without exposing tokens to the browser.
- **Another user's sessions (`/admin/users/{sub}/sessions`, admin role only):** lists that account's sessions through `GET /auth/api/v1/admin/users/{sub}/sessions` (paginated, 20 per page), revokes one via the matching `DELETE`, and signs the account out everywhere with `POST /auth/api/v1/admin/users/{sub}/sessions/revoke-all`.

### Access and capability tokens

The app authenticates browser requests with the opaque session token held in
the `HttpOnly` cookie; the browser never reads it. Access tokens
(short-lived EdDSA JWTs bound to an audience/scope and the session) and
capability tokens (short-lived, operation-scoped grants) are issued by auth.

- **Access tokens never reach browser JavaScript.** `mintAccessToken` in
  `src/lib/auth-client.ts` is a retained, tested example for a non-media
  audience. A backend feature can exchange the current session for, for example,
  audience `reports` and scope `reports:read`, then call that service over the
  backend network. It is not a media credential.
- **Capabilities are deliberately browser-delivered bearer grants** for one
  operation. The demo app's media reads and tus upload use them: the browser
  receives only `?cap=<jwt>` or `Authorization: Upload <jwt>` for the scoped
  asset/reference/namespace/upload, never the session or an access token.
  Speech uses capabilities too: `POST /api/speech/capability` mints
  `speech_stt`, `speech_interrupt`, optional `speech_tts`, and an optional
  request-scoped `speech_phrases` grant for `phrases` mode; the shared speech
  client presents them directly to `/speech/recognition` and
  `/speech/synthesis`. Capabilities are never stored in cookies by this app.
- Media modules must not import `mintAccessToken`; a boundary test enforces the
  separation, and media-server rejects access tokens (`typ=at+jwt`,
  `token_use=access`) as invalid capabilities. The app does not register a
  `media` access-token audience/scope. Speech server-side modules follow the
  same pattern, and a source-boundary test prevents client components from
  importing speech management modules or referencing `SPEECH_API_TOKEN`.
  Message capabilities — `message_box` with box
  `inbox`/`outbox` for direct mail or `box: "none"` plus `group_scope`
  `member`/`all` for groups/threads (admin reads use `all`; sender retry uses
  `outbox`), `message_send` with validated `max_recipients` (default 1 for
  direct sends; runtime group/thread/audience budget up to 1,000,000,
  enforced at group send and explicit-audience entry add/seal/send),
  `message_notifications` with `action: "manage"` for the caller's
  notification address/preferences, `message_group_manage` with `scope`
  `owned` only and `max_members` 1–1,000,000, and `message_moderation` with
  `action: "status"` or `"acknowledge"` for self-only warning/ban status and
  warning acknowledgement — are minted and used entirely server-side; the app never registers a message browser capability
  route, and the boundary test prevents client components from referencing
  capability tokens, `MESSAGE_API_TOKEN`, `MESSAGE_CURSOR_KEY`,
  `MESSAGE_CONTENT_KEY`, `MESSAGE_SERVICE_URL`, raw auth
  subjects, broadcast records, or server-only message modules. See
  [messages.md](messages.md) and
  [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#purpose-registration).

The media service owns its capability contract. `src/lib/media-contract.ts`
fetches and validates it during the seed, fails closed on media-owned drift,
and adds this app's first-party client to the purpose minter union. See
[media-admin.md](media-admin.md) for the four purposes the demo exercises.

Speech follows the same contract-registration pattern:
`src/lib/speech-contract.ts` fetches and validates the speech contract during
the seed, fails closed on speech-owned drift, registers all exposed purposes
(including `speech_phrases`), and unions this app into the minter set. The app
owns only the active interrupt profile in `site_config`
(`src/lib/speech-active-profile.ts`); phrase-detection profiles are
request-scoped through the capability BFF. See [speech-demo.md](speech-demo.md).

## Login Flow

```text
User submits username + password (LoginForm)
  │
  Server Action: login()  (src/app/login/actions.ts)
    ├─ authClient.login(identifier, password, AUTH_CLIENT_ID, clientIp)
    │     →  POST auth:${AUTH_PORT:-8082}/auth/api/v1/sessions
    │     ├─ 401 invalid_client → "Sign-in is not configured for this app…"
    │     ├─ 401 other          → "Invalid username or password."
    │     ├─ 403 account_banned → "This account is banned…" (with the expiry when provided)
    │     ├─ 403 other          → "This account is disabled."
    │     └─ 429                → "Too many sign-in attempts…"
    ├─ setSessionCookie(sessionToken, session.absoluteExpiresAt)
    │     →  one __Host-app_session cookie
    └─ redirect /admin for admins, / otherwise

AdminLayout: isAdmin() → getCurrentUser() (/sessions/current + user_roles)
             → redirect /login if not admin
Logout: destroySession() → DELETE /sessions/current + clear cookie → /
```

### Files Involved

| File | Role |
|---|---|
| `src/lib/auth-client.ts` | Server-only typed client for the auth service (login, current session, session list/revoke, access tokens, capability mint/purpose management, management reads/writes, config discovery) |
| `src/lib/media-contract.ts` | Fetches/validates media's contract, compares media-owned fields, registers purposes and unions minters in the seed. |
| `src/lib/speech-contract.ts` | Server-only speech management client and seed-time contract validation/registration; verifies requested phrase profiles for the capability BFF and backs `/admin/speech`. |
| `src/lib/message-contract.ts` | Seed-time fetch/validation/registration of the message service's capability contract (revision 3) and five purposes (`message_box`, `message_send`, `message_notifications`, `message_group_manage`, `message_moderation`), with fail-closed owned-drift checking; skipped when `MESSAGE_SERVICE_URL` is unset. |
| `src/lib/message-client.ts`, `src/lib/message-capabilities.ts` | Server-only runtime-guarded message data/admin clients (inbox/outbox with cursor pagination, groups, memberships, threads, explicit-protection sends, audience metadata/entries/seal/delete, sender retry, read-only admin fan-out, notifications preferences, self moderation status/acknowledgement, admin moderation block list/directory/users/warnings/bans/events) and claim-validated capability minting; normalized errors and bounded timeouts. |
| `src/lib/message-crypto-protocol.ts`, `src/lib/message-crypto-browser.ts`, `src/lib/message-content-crypto.ts`, `src/lib/message-crypto-store.ts` | Client-safe canonical envelope/AAD/protocol primitives and bounds, browser-only WebCrypto identity/backup/group-key/envelope handling with IndexedDB storage, server-only `MESSAGE_CONTENT_KEY` managed/plaintext crypto, and app SQLite crypto/prepared-send tables and CAS helpers. |
| `src/lib/message-audiences.ts`, `src/lib/message-labels.ts`, `src/lib/message-groups.ts`, `src/lib/message-broadcasts.ts`, `src/lib/message-recipients.ts`, `src/lib/message-sender.ts` | Server-only staged explicit-audience wrappers/cleanup sweep, app-owned label catalog/non-admin cap, group policy/runtime limits/titles, bounded broadcast operation records/state helpers, bounded username/member/participant resolution with eligibility filtering, and sender display-name snapshot sanitization. |
| `src/app/messages/settings/` | Self-service display-name form (`PATCH /auth/api/v1/me` with forwarded client IP), notification address/preferences/mute settings, E2EE identity/recovery/backup/reset controls, and the emailed confirm action. |
| `src/lib/app-origin.ts` | Server-only canonical `PUBLIC_ORIGIN` validation used to build verification links without request headers. |
| `src/lib/speech-active-profile.ts` | App-owned active interrupt profile in `site_config`, including the absent-only seed from `.env.seed` and the admin upsert. |
| `scripts/seed.ts` (`dist/scripts/seed.js`) | One-shot production initialization entrypoint; registers the first-party client, reconciles the admin, registers the media/speech/message contracts, seeds the configured active interrupt profile, and exits non-zero on failure or `unavailable` |
| `src/lib/auth.ts` | One-cookie handling, `getCurrentUser()`/`isAdmin()`, current-session validation/logout |
| `src/lib/db.ts` (`user_roles`) | App-owned role assignments |
| `src/app/login/actions.ts` | Server Action — calls the auth service, sets the session cookie |
| `src/app/api/speech/capability/route.ts` | `POST` — session-authenticated, same-origin speech capability mint for the shared client, including an optional request-scoped phrases profile |
| `src/app/admin/speech/` (`page.tsx`, `actions.ts`, `active-profile-form.tsx`, `phrase-profile-editor.tsx`, `speech-settings-form.tsx`) | Admin speech settings, phrase profiles, and active interrupt profile control |
| `src/app/admin/users/` (`actions.ts`, `user-forms.tsx`, `pagination.ts`, `deleted/page.tsx`, `[sub]/sessions/`) | Admin-only create/remove/purge Server Actions, client forms, list pagination, tombstones, and per-user session revocation |
| `src/app/admin/sessions/` (`page.tsx`, `actions.ts`, `session-controls.tsx`) | The signed-in admin's session list/revoke and the client session probe |
| `src/app/admin/auth/` (`actions.ts`, `auth-settings-form.tsx`, `page.tsx`) | Admin runtime auth-settings page (session/token TTLs, password minimum, clock skew) backed by the auth settings API |
| `src/app/api/auth/session/route.ts` | `GET` — current-session probe (`{authenticated, username, isAdmin}`) |
| `src/app/verify/` (`page.tsx`, `verify-form.tsx`, `actions.ts`) | Public one-time verification link page and its confirm Server Action |
| `web-deploy-env/auth-server/` | Accounts, passwords, sessions, keys, tokens (submodule) |

### Admin Credentials

The admin account is configured by `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.seed` (the dev runner defaults the password to `admin-password` when the file does not set it) and is enforced by the one-shot seed job in production or the dev startup fallback. There are no demo guest accounts; create additional accounts from `/admin/users` or via the auth management API.

## Access Control

Admin routes are protected at the layout level in `src/app/admin/layout.tsx` via `isAdmin()`, which resolves the session through the auth service and the role from `user_roles`. This is a server-side redirect: unauthorised requests never receive admin content.

### Same-origin API checks

Server Actions use Next.js's built-in Origin check. The cookie-authenticated media and speech POST route handlers call `src/lib/same-origin.ts` explicitly because route handlers do not get that protection.

The check compares the browser's `Origin` host to the public request host: `X-Forwarded-Host` first, then `Host`, then `request.url`. It cannot use `request.url` alone because the standalone server builds it from `HOSTNAME`/`PORT` (`http://0.0.0.0:3000`), not the public `Host`. The scheme is deliberately ignored: Cloudflare terminates TLS and Caddy forwards HTTP, so the browser sends `https://<host>` while the app sees `http://<host>`. Caddy sets `X-Forwarded-Host` from `Host` and discards client values (this deployment configures no trusted proxies); see [`web-deploy-env/docs/client-ip.md`](../../web-deploy-env/docs/client-ip.md).

A missing `Origin` is allowed so server-to-server calls work; a foreign, `null`, or hostless Origin is rejected. This is CSRF defense only. Authorization still comes from the session cookie and `isAdmin()`. Rejection logs include the Origin and host values with control characters stripped and length clamped; cookies, bodies, and query strings are never logged.

## Known Limits & Design Boundaries

| Issue | Current state | Recommendation |
|---|---|---|
| MFA / passkeys | **Deliberately not chosen for now** — future support is an option if a deployment needs it, not a promise (see the [auth service design boundaries](../../web-deploy-env/docs/auth-server.md#design-boundaries)): more advanced features needing enrollment/recovery UX and (for passkeys) platform authenticator + mobile-app support, disproportionate for this framework today | Revisit only with explicit direction; the login→token-issuance seam is where a second factor would slot in |
| No refresh token | An expired session requires signing in again. This is intentional: the session is the root credential and the app holds no second credential to rotate. | Adjust the auth service's session TTL settings if users need longer sessions; do not reintroduce app-held refresh tokens |
| CSRF | Server Actions' same-origin default, the `SameSite=Lax` `__Host-` cookie, and an explicit same-host `Origin` check on cookie-authenticated POST route handlers (see [Same-origin API checks](#same-origin-api-checks)) | Keep the Origin check on any new cookie-authenticated API route |
| Account lifecycle | Accounts are managed via the auth management API / admin UI; no public sign-up | Keep it that way unless the product needs self-service registration |

## Reset

Auth account bans remain separate from message-service messaging bans: messaging bans are keyed by `auth_sub` in the message service, block sending and conversation mutations while preserving reads/settings/cleanup, and do not affect login or sessions. Auth still owns account status, password, and session revocation; the message moderation directory reads usernames/display names through bounded server-side auth searches and lookups. See [messages.md](messages.md) and [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#block-word-moderation-manual-warnings-and-messaging-bans).

Breaking auth or message contract/data changes require a destructive reset rather than a migration; see [auth-initialization.md](../architecture/auth-initialization.md#destructive-auth-datacontract-reset-and-e2ee-cleanup) and [`web-deploy-env/docs/auth-server.md`](../../web-deploy-env/docs/auth-server.md#destructive-reset) for the reset procedure. E2EE identities and backups cannot survive an auth wipe.
