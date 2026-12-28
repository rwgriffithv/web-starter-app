# Error Handling

- **Date:** 2026-06-29
- **Scope:** 404 page and error boundary implementation

## Overview

Next.js App Router provides two built-in error handling mechanisms:

| File | Type | Purpose |
|---|---|---|
| `not-found.tsx` | Server Component | Rendered when `notFound()` is called or route is unmatched |
| `error.tsx` | Client Component | Rendered when a runtime error is thrown during render |

## 404 — Not Found (`src/app/not-found.tsx`)

The custom 404 page handles two scenarios:

1. **Unmatched routes** — Any URL that doesn't match a route file
2. **Explicit `notFound()` calls** — From Server Components or Server Actions

```typescript
export default function NotFound() {
  return (
    <main>
      <h1>404</h1>
      <p>Page not found.</p>
      <Link href="/">Go Home</Link>
    </main>
  );
}
```

This is a **Server Component** — no client-side JavaScript is required to render the 404 page. It reuses the root layout (header, footer) automatically through Next.js layout nesting.

### Route Coverage

```
/                    →  Landing page
/about               →  About page
/features            →  Features page
/features/speech     →  Signed-in speech demo
/login               →  Login page
/verify              →  One-time verification page
/admin               →  Admin dashboard
/admin/users         →  User management
/admin/users/deleted →  Deleted accounts and permanent delete
/admin/users/[sub]/sessions → Another user's active sessions
/admin/sessions      →  Active sessions and session probe
/admin/auth          →  Auth runtime settings
/admin/media         →  Media backgrounds (Upload/Browse picker) and limits
/admin/media/library →  Public/Private media library, search, tags, uploads, delete
/admin/media/asset/[id] →  Public/private asset detail
/admin/speech        →  Speech settings and phrase profiles
/admin/settings      →  General settings
/admin/messages      →  Message settings, labels, and moderation directory
/admin/messages/broadcast → Admin message broadcast composer and runner
/admin/messages/groups → Read-only message groups and failed fan-out
/admin/messages/moderation → Moderation block-word list and warnings
/messages            →  Signed-in messages area
/messages/inbox      →  Message inbox
/messages/inbox/[id] →  Delivery detail
/messages/outbox     →  Message outbox
/messages/outbox/[id] →  Outbox detail and sender retry
/messages/conversations → Unified conversations
/messages/threads/[id] →  Flat thread
/messages/new        →  New conversation creation (Direct message / Group)
/messages/[id]       →  Conversation detail
/messages/settings   →  Display name, notification preferences, and E2EE settings
/messages/settings/confirm → Notification address confirmation
/api/health          →  Health check
/api/auth/session    →  Current-session probe
/api/speech/capability →  Signed-in speech capability mint
/api/admin/media/upload           →  Admin picker upload staging
/api/admin/media/upload-capability →  Admin media_upload capability
/api/admin/media/finalize         →  Admin picker target or library publication
/api/admin/media/derivative-status → Admin derivative status polling
/api/media/background-status      →  Public home background video status
/anything-else       →  404
```

Any route not listed above triggers `not-found.tsx`.

## Error Boundary (`src/app/error.tsx`)

The error boundary catches **runtime errors** thrown during rendering of any route or its layout. This includes:

- Database connection failures
- Unexpected `null`/`undefined` dereferences
- Rendering errors in Server Components

```typescript
"use client";

export default function Error({ error, reset }: ErrorProps) {
  return (
    <main>
      <h1>Something went wrong</h1>
      <p>An unexpected error occurred. Please try again.</p>
      {error.digest && <p>Reference: {error.digest}</p>}
      {process.env.NODE_ENV !== "production" && (
        <details>
          <summary>Error details (development only)</summary>
          <pre>{error.message}</pre>
        </details>
      )}
      <button onClick={reset}>Try Again</button>
    </main>
  );
}
```

The boundary always renders a fixed user-facing message; the raw message is
shown only in development, and `error.digest` is surfaced so a user can quote
it when reporting the failure.

This must be a **Client Component** (`"use client"`) because the `error` and `reset` props are provided by the React error boundary runtime, which only works on the client.

### Props

| Prop | Type | Description |
|---|---|---|
| `error` | `Error & { digest?: string }` | The thrown error object. `digest` is a Next.js-generated hash for log correlation. |
| `reset` | `() => void` | Callback to re-render the failed segment. |

### Recovery Flow

```
Error thrown in render
  │
  ▼
error.tsx mounts (client)
  │  Shows error message + "Try Again" button
  │
  User clicks "Try Again"
  │
  reset() called
  │
  Next.js re-renders the segment
  │
  ┌── Success → page resumes normal operation
  │
  └── Error again → error.tsx re-mounts
```

## Error Handling Strategy

| Scenario | Mechanism | User Experience |
|---|---|---|
| Route not found | `not-found.tsx` | Clean 404 page with "Go Home" link |
| Runtime error in page | `error.tsx` | Friendly message with "Try Again" button |
| Database connection failure | `error.tsx` | Caught by error boundary, retryable |
| Server Action error | Structured return `{ success, error }` | Error message displayed in form |
| API route error | `try/catch` → JSON error with an appropriate status | JSON error response |

### Server Action Errors

Server Actions do NOT throw errors to the client. Instead, they return structured responses:

```typescript
interface ActionResponse<T = undefined> {
  success: boolean;
  data?: T;
  error?: string;
}
```

The login action (`src/app/login/actions.ts`) returns `{ error }` for service rejections instead of throwing, for example:

```typescript
let result;
try {
  result = await authLogin(
    username,
    password,
    configuredClientId(),
    await forwardedClientIp(),
  );
} catch (error) {
  if (error instanceof AuthServiceError) {
    if (error.status === 429) {
      return { error: "Too many sign-in attempts. Please try again shortly." };
    }
    if (error instanceof BannedLoginError) {
      return { error: bannedLoginMessage(error.bannedUntil) };
    }
    if (error.status === 403) {
      return { error: "This account is disabled." };
    }
    if (error.status === 401) {
      return { error: "Invalid username or password." };
    }
  }
  return { error: "Sign-in is unavailable right now. Please try again later." };
}
```

See [authentication.md](authentication.md) for the flow; the error is displayed inline in the form via the Client Component's `useActionState` state.
