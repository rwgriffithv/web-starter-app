# Error Handling

- **Date:** 2026-12-29
- **Scope:** SPA error views, not-found routing, and API error responses

## Overview

The Vue SPA owns two visible error surfaces, while the Go app server owns HTTP
error semantics:

| Surface                                     | Owner                                         | Purpose                                              |
| ------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| `client/src/components/ui/NotFoundView.vue` | Vue Router catch-all and dynamic entity views | Unknown routes and missing dynamic entities          |
| `client/src/components/ui/ErrorView.vue`    | `client/src/app/App.vue` error capture        | Unexpected render/runtime errors with retry          |
| `{ success:false, error }` / HTTP status    | Go HTTP handlers                              | Validation, auth, service, and missing-entity errors |

## 404 — Not Found

The catch-all route in `client/src/app/router.ts` maps unknown paths to
`NotFoundView`, which renders the “404 / Page not found.” panel with a “Go Home”
link inside the site shell. Dynamic views (for example a missing conversation,
message, media asset, or user) also render the not-found state when their API
response reports a missing entity.

Route coverage includes public pages, `/login`, `/verify`, all `/admin/**`
views, all `/messages/**` views (including `/messages/new?type=group`,
`/messages/settings/confirm`, and dynamic detail routes), plus the `/api/*`
endpoints listed in
[`docs/architecture/api-parity-inventory.md`](../architecture/api-parity-inventory.md).
`/messages/conversations` is a client redirect to `/messages`.

Because Caddy serves `/srv/app/index.html` for client routes (HTTP 200 by
design), the not-found view is client-rendered; missing `/assets/*` files stay
an HTTP 404 from Caddy and never fall back to the index document.

## Error Boundary

`client/src/app/App.vue` uses `onErrorCaptured` to catch unexpected errors from routed
views and renders `ErrorView` with the error and a retry action. `ErrorView`:

- always shows the fixed user-facing message and “Try Again” button;
- shows raw error details only when `import.meta.env.DEV` is true;
- emits `retry`, which clears the captured error and lets the router re-render
  the current route.

## API Error Contract

Browser feature APIs throw `ApiError` from `client/src/api/client.ts`:

- non-2xx responses carry the HTTP status and the server error code (or
  `request_failed_<status>`), with `Cache-Control: no-store` set by the Go
  server;
- action-derived endpoints return `{ success: false, error: "..." }` with HTTP
  200 in the structured-envelope style, and `apiEnvelope` converts that into an
  `ApiError(200, code)`;
- network failures map to `ApiError(0, "network_error")`, finite per-call
  timeout budgets map to `ApiError(0, "timeout")`, and caller aborts keep the
  `AbortError`;
- `403 forbidden` maps to permission denied, distinct from `401`/expired
  credentials; `503 auth_unavailable` marks the auth store unavailable (keeping
  any known user) and triggers the degraded session notice;
- feature API modules validate and map the documented payload shapes once;
  views and stores consume the mapped domain types and do not open raw
  transport calls.

Views display action/API errors inline near the triggering form or action
using typed error codes and feature-owned user-safe messages. Server-side
authorization and validation are authoritative; client checks are UX only.

## Error Handling Strategy

| Scenario                                 | Mechanism                                                                                        | User Experience                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Unknown client route / missing entity    | `NotFoundView`                                                                                   | Clean 404 panel with “Go Home” link               |
| Unexpected render/runtime error          | `App.vue` error capture + `ErrorView`                                                            | Friendly message with “Try Again”                 |
| Validation/auth/service failure from API | `ApiError` + envelope handling                                                                   | Inline error near the control                     |
| Invalid/cross-origin mutation            | Go same-origin check returns 403                                                                 | Error message displayed by the view               |
| Missing/deleted session                  | API returns 401; router guard redirects `/admin/**` to `/login`                                  | Login prompt                                      |
| Auth service/role store outage           | Protected APIs return `503 auth_unavailable`; SPA shows `/auth-unavailable` or a degraded banner | Retry; no false sign-out while known user remains |
| Authenticated non-admin admin request    | `403 {success:false,error:"forbidden"}`                                                          | Permission-denied message                         |
| Infrastructure failure                   | Container healthcheck / `deployment-check.sh`                                                    | Operator-visible failure, no silent fallback      |
