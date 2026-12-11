# Authentication

- **Date:** 2026-06-30 (rewritten 2026-12-06)
- **Scope:** Login flow, session tokens, and access control — via the shared auth service

## Design Decision: Shared Auth Server, App-Owned Roles

Authentication is provided by the **auth service** in `web-deploy-env/auth-server/` (see [docs/architecture/auth-server.md](../architecture/auth-server.md) and `web-deploy-env/docs/auth-server.md` for the service itself). This app does not store passwords or sign session cookies.

The boundary is deliberate:

| Owner | Responsibility |
|---|---|
| **Auth server** | Accounts, password verification, login, token issuance/rotation/revocation — see [web-deploy-env/docs/auth-server.md](../../web-deploy-env/docs/auth-server.md) |
| **This app** | Role definitions, `user_roles(auth_sub, role)` assignments, every permission check (`isAdmin()`, upload limits, …), and the browser session cookies |

The auth server answers *"who is calling?"*; this app answers *"what may they do here?"*.

## How Authentication Works

### Session cookies (this app)

On login the auth service returns a token pair; this app stores it as two cookies:

- `session` — the access token, read on every request.
- `refresh_token` — the refresh token, used only to rotate the pair.

Both are `httpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, with `Max-Age` derived from the token expiry. `getCurrentUser()` validates the access token against the auth service (`GET /auth/api/v1/me`) on every resolution, so revocation takes effect immediately; there is no app-side signing secret (`SESSION_SECRET` no longer exists). `refreshSession()` rotates the pair from Server Actions/route handlers (RSC cannot write cookies), and `destroySession()` revokes the refresh family and clears both cookies.

Token formats, TTLs, rate limits, and password policy are the auth server's; its documentation is the source of truth.

### Roles (this app)

- `user_roles(auth_sub, role)` in the app database is the only role store. Roles are `admin` (privileged) and `guest` (the default); a missing row means `guest`.
- **First admin (one-shot seed job):** production runs `dist/scripts/seed.js` from the app image after auth is healthy and before the new app release starts (`web-deploy-env/scripts/deploy.sh` → `docker compose --profile seed run --rm seed`). The job reuses `src/lib/initial-admin.ts`: if the auth service has no accounts, it creates the first admin from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.seed` and grants it the `admin` role. If the env username already exists, it enforces the password through the auth service's idempotent reset and then ensures the role; an inactive account is revoked, its password is enforced, and only then is it reactivated. A banned or soft-deleted account fails with instructions instead of being restored. The seed service loads `.env.app` plus `.env.seed`; the long-running app loads only `.env.app` and never receives the password. `npm run dev` keeps a dev-only startup fallback (`src/instrumentation.ts`), so local work needs no separate job. No password configured → the seed skips and logs one warning; a missing `ADMIN_USERNAME` outside development fails closed, even when the password is also empty.
- `getCurrentUser()` returns the auth identity plus this app's role; `isAdmin()` checks `role === "admin"`.
- **Verification demo (generic account token):** on `/admin/users` an admin can mint a one-time verification link per user (auth purpose `verify`, 1 hour). `/verify?token=…` renders a confirm form; submitting it posts the token server-side to the auth service's generic confirm endpoint, which consumes it once and returns the identity; the app then upserts `verified_identities` (shown as a `verified` badge). The effect is an upsert only so that a successful confirmation is idempotent. Confirmation is deliberately at-most-once: if the app's local write fails after the token is consumed, that token cannot be retried, and the app must log the failure and show a generic message telling the user to request a new verification link. The token travels in the URL (browser history) by design of link-based flows; the 1-hour TTL and single use bound the exposure.
- Admin pages read identities from the auth service (management API) and join them with `user_roles` for badges/counts.
- **User management (`/admin/users`, admin role only):** admins can create accounts (username, name, password; role defaults to `guest`, selectable `admin`), remove accounts, and ban/unban them. Server Actions re-check `isAdmin()` on every call; removing your own account or the last **usable** admin is refused (the guard resolves the local admin rows against the live auth service and does not count deleted, inactive, or currently banned accounts; app-initiated removals are serialized in-process, and an out-of-band management-API deletion can still race). Disabled self-removal/self-ban controls show an inline explanation, and any Server Action refusal is rendered next to the button. Removal is a soft delete that revokes sessions and **keeps the username reserved**; `/admin/users/deleted` lists tombstones and offers **Delete permanently**, which frees the username for a new account. Everyone else gets the default `guest` role — they can sign in but never reach `/admin`. The listing is paginated (20/page via `?page=`), and bans are timed only (1 hour/24 hours/7 days/30 days): the account and its refresh chain survive, sign-in answers "This account is banned…", and a ban lifts on its own when it expires. The create form's password minimum comes from `GET /auth/api/v1/config`.
- **Sessions (`/admin/sessions`, admin role only):** lists the signed-in admin's active refresh families via `GET /auth/api/v1/sessions` and revokes one via `DELETE /auth/api/v1/sessions/:familyId`. A client panel exercises the app's two session routes: `GET /api/auth/session` (introspection probe returning `{authenticated, username, isAdmin}`) and `POST /api/auth/refresh` (rotates both httpOnly cookies). Tokens never reach the browser. Other service capabilities (password reset, restore/purge, audit) are documented in the auth-server doc for apps to build on.

## Login Flow

```text
User submits username + password (LoginForm)
  │
  Server Action: login()  (src/app/login/actions.ts)
    ├─ authClient.login(identifier, password)  →  POST auth:${AUTH_PORT:-8082}/auth/api/v1/login
    │     ├─ 401 → "Invalid username or password."
    │     ├─ 403 account_banned → "This account is banned…" (with the expiry when provided)
    │     ├─ 403 other → "This account is disabled."
    │     └─ 429 → "Too many sign-in attempts…"
    ├─ setSessionCookies(pair)  →  session + refresh_token cookies
    └─ redirect /admin

AdminLayout: isAdmin() → getCurrentUser() (/me + user_roles) → redirect /login if not admin
Logout: destroySession() → auth logout (revoke refresh family) + clear cookies → /
```

### Files Involved

| File | Role |
|---|---|
| `src/lib/auth-client.ts` | Server-only typed client for the auth service (login, refresh, logout, identity, management reads/writes, config discovery) |
| `scripts/seed.ts` (`dist/scripts/seed.js`) | One-shot production initialization entrypoint; calls `ensureInitialAdminWithRetry()` and exits non-zero on `unavailable` |
| `src/lib/auth.ts` | Cookie handling, `getCurrentUser()`/`isAdmin()`, session refresh/revocation |
| `src/lib/db.ts` (`user_roles`) | App-owned role assignments |
| `src/app/login/actions.ts` | Server Action — calls the auth service, sets cookies |
| `src/app/admin/users/` (`actions.ts`, `user-forms.tsx`, `pagination.ts`, `deleted/page.tsx`) | Admin-only create/remove/purge Server Actions, client forms, list pagination helpers, and the tombstone view |
| `src/app/admin/sessions/` (`page.tsx`, `actions.ts`, `session-controls.tsx`) | Admin session list/revoke and the client probe/refresh panel |
| `src/app/admin/auth/` (`actions.ts`, `auth-settings-form.tsx`, `page.tsx`) | Admin runtime auth-settings page (TTLs, password minimum, rate limits) backed by the auth settings API |
| `src/app/api/auth/refresh/route.ts` | `POST` — rotate session cookies on demand (client-triggerable) |
| `src/app/api/auth/session/route.ts` | `GET` — introspection session probe (`{authenticated, username, isAdmin}`) |
| `src/app/verify/` (`page.tsx`, `verify-form.tsx`, `actions.ts`) | Public one-time verification link page and its confirm Server Action |
| `web-deploy-env/auth-server/` | Accounts, passwords, tokens (submodule) |

### Admin Credentials

The admin account is configured by `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env.seed` (the dev runner defaults the password to `admin-password` when the file does not set it) and is enforced by the one-shot seed job in production or the dev startup fallback. There are no demo guest accounts; create additional accounts from `/admin/users` or via the auth management API.

## Access Control

Admin routes are protected at the layout level in `src/app/admin/layout.tsx` via `isAdmin()`, which resolves the identity through the auth service and the role from `user_roles`. This is a server-side redirect: unauthorised requests never receive admin content.

## Known Limits & Design Boundaries

| Issue | Current state | Recommendation |
|---|---|---|
| MFA / passkeys | **Deliberately not chosen for now** — future support is an option if a deployment needs it, not a promise (see the auth-server doc): more advanced features needing enrollment/recovery UX and (for passkeys) platform authenticator + mobile-app support, disproportionate for this framework today | Revisit only with explicit direction; the login→token-issuance seam is where a second factor would slot in |
| Access-token refresh in RSC | `getCurrentUser()` validates the access token only; an expired access token with a valid refresh token requires re-login from server-rendered pages (refresh rotation rewrites cookies, which RSC cannot do) | Use `refreshSession()` from Server Actions/route handlers; or a route handler dedicated to refresh |
| CSRF | None beyond Server Actions' same-origin default + `SameSite=Lax` cookies | Add tokens for any new cookie-authenticated API routes |
| Account lifecycle | Accounts are managed via the auth management API / admin UI; no public sign-up | Keep it that way unless the product needs self-service registration |

## Breaking Change Note

Accounts and sessions from the previous in-app auth (`prod.db.users`, `SESSION_SECRET`) do not carry over. Per `migration-standards.md`, no migration or compatibility shim runs in the app/bootstrap/container lifecycle: recreate accounts through the auth management API (or the admin UI) and everyone signs in again.
