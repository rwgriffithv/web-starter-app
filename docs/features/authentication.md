# Authentication

- **Date:** 2026-06-30 (updated 2026-12-06)
- **Scope:** Login flow, session management, and access control

## Design Decision: Minimal Auth

Authentication uses a **cookie-based session** with an HMAC-SHA256 signed JSON payload. This is intentionally minimal — the project's primary purpose is to demonstrate a production-ready **deployment stack** (Docker + Caddy + Cloudflare Tunnel + SQLite), not auth patterns.

**Why not Auth.js (NextAuth)?**

| Factor | Decision |
|---|---|
| Scope | The starter exists to demo the deploy pipeline, not auth. Auth is incidental. |
| Vendor lock-in | A small amount of custom code vs vendor-specific schemas and adapter config. Keeps the parent free to pick any auth library. |
| Complexity | Auth.js adds OAuth config, callback routes, a database adapter, provider keys — all noise for a demo deployment. |
| Replaceability | The current auth is trivial to swap. The docs link to production alternatives. |

**Important:** This is a demo auth implementation. For production, swap to Auth.js, Lucia, or signed JWTs via `jose`.

## How Authentication Works

Auth has two parts — **credentials** (per-user password hashes) and a **signed session**.

### Credentials

- The `users` table stores `username`, `name`, `role`, and a scrypt password hash (`salt:hash`, produced by `hashPassword()` in `src/lib/auth.ts`).
- Login looks the user up by `username` and verifies the password with `verifyPassword()` (scrypt + `timingSafeEqual`).
- There is no shared login password. Every user has their own hash.
- `ADMIN_USERNAME` / `ADMIN_PASSWORD` are optional and only used to seed the first admin when the database has no admin user (`seedDefaults()` in `src/lib/db.ts`). They are not needed for sessions. Changing them later does not change an existing user's password.
- If the database has no admin and these variables are unset, no admin can sign in until one is created (run `npm run db:seed` or set the seed variables and restart); the server logs a warning once.
- `npm run db:seed` inserts demo users with hashed passwords; the admin uses `ADMIN_PASSWORD`, and `alice` / `bob` / `charlie` use their username as the password.
- `SESSION_SECRET` signs the session cookie and is required at runtime.

### The User Database: `db-seed`

Tables are auto-created by the app on first connection. `npm run db:seed` (running `scripts/db-seed.ts`) inserts users into the SQLite `users` table:

| Username | Name | Role | Password |
|---|---|---|---|
| `admin` (or `ADMIN_USERNAME`) | Admin User | admin | `ADMIN_PASSWORD` (default `admin`) |
| `alice` | Alice Johnson | user | `alice` |
| `bob` | Bob Smith | user | `bob` |
| `charlie` | Charlie Brown | user | `charlie` |

## Implementation

### Session Creation (`src/lib/auth.ts`)

```typescript
function createSession(user: User): string {
  const session = { userId: user.id, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS };
  return signSession(JSON.stringify(session)); // payload.hmac
}
```

### Session Parsing

`verifySession()` splits the cookie at the last dot, recomputes the HMAC-SHA256 with `SESSION_SECRET`, compares it with `timingSafeEqual`, then rejects the session when `exp` is missing or in the past.

On each request, the cookie is verified and the user id is loaded from the database. A missing, malformed, expired, or tampered cookie yields `null` and the user is treated as unauthenticated. The 8-hour TTL is enforced by the payload, not only by the cookie's `maxAge`.

### Guard Functions

| Function | Returns | Purpose |
|---|---|---|
| `getCurrentUser()` | `User \| null` | Fetch full user row from DB for the session |
| `isAdmin()` | `boolean` | Check the database role of the signed-in user |

## Login Flow

```
User visits /login
  │
  ├─ Already has valid session? → redirect /admin
  │
  └─ Shows LoginForm (Client Component)
       │
       User submits username + password
       │
        Server Action: login()
          ├─ Query: SELECT * FROM users WHERE username = ?
          ├─ verifyPassword(password, user.password) → scrypt + timingSafeEqual
          │     (failure) → return { error: "Invalid username or password." }
          │
          └─ Set cookie: session=<signed payload>
               └─ redirect /admin
```

### Files Involved

| File | Role |
|---|---|
| `src/app/login/page.tsx` | Login page — checks session, redirects if authenticated |
| `src/app/login/login-form.tsx` | Client form using `useActionState` from `react` |
| `src/app/login/actions.ts` | Server Action — validates credentials, sets cookie |
| `src/lib/auth.ts` | Password hashing and session read/create utilities |

### Demo Credentials

| Field | Value |
|---|---|
| Username | `admin` (or `ADMIN_USERNAME`) |
| Password | `ADMIN_PASSWORD` env var (defaults to `"admin"`) |

## Access Control

Admin routes are protected at the layout level in `src/app/admin/layout.tsx`:

```typescript
export default function AdminLayout({ children }) {
  if (!isAdmin()) redirect("/login");
  return <div className="admin-layout">...</div>;
}
```

This is a **server-side redirect** — the client never receives admin page content if unauthorised. The redirect runs before any page component renders.

## Session Cookie Attributes

| Attribute | Value |
|---|---|
| Name | `session` |
| HTTP-only | `true` |
| Secure | `true` |
| SameSite | `Lax` |
| Path | `/` |
| Max-Age | 28800 (8 hours) |

## Security Considerations

| Issue | Current State | Recommendation |
|---|---|---|
| Password model | Per-user scrypt hashes | Keep, or move to Argon2/bcrypt via a library |
| Session signing | HMAC-SHA256 with `SESSION_SECRET`, server-enforced `exp` | Rotate the secret to invalidate sessions; consider a server-side session store |
| CSRF protection | None (Server Actions are same-origin by default) | Add CSRF token for state-changing operations |
| Brute force | No rate limiting on login | Add exponential backoff or CAPTCHA |
| Session invalidation | Cookie cleared by `destroySession()` / logout | Server-side revocation if sessions must be invalidated remotely |

For a production-grade auth solution, consider [Auth.js](https://authjs.dev), [Lucia](https://lucia-auth.com), or signed JWTs via `jose`. The current implementation is designed to be swapped without changing the rest of the application.
