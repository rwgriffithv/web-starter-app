# Admin Dashboard

- **Date:** 2026-12-29
- **Scope:** Admin panel routes, sidebar layout, and page behavior

## Overview

The admin dashboard is a set of protected routes under `/admin`. The Vue router
guard redirects unauthenticated or non-admin users to `/login`; every admin API
route in the Go app server independently enforces the `admin` role, so client
navigation guards are UX only. Unauthorized requests never receive admin data.

## Layout

- **Route guard and shell:** `client/src/app/router.ts` marks `/admin/**` routes with
  `requiresAdmin` and applies the `admin` layout. `client/src/components/layout/
  AdminShell.vue` provides the collapsible sidebar and admin background.
- **Admin background refresh:** The shell and `/admin/media` share
  `useAdminBackgroundStore` so successful admin-background mutations refresh
  the persistent shell background in place with a fresh private capability.
  Behavior and lifecycle are owned by
  [Media Admin & Library](media-admin.md).
- **Responsive behavior:** At 900px and wider the sidebar is inline; below
  900px it becomes an overlay drawer scoped to the admin area (not covering the
  global site header/footer). The scrim, close button, Escape, or link
  navigation closes it; page content is `inert` while open.
- **Sidebar links:** Dashboard, Users, Sessions, Auth, Media, Library, Speech,
  Messages, and Settings, plus **Back to Site**. Groups, moderation, and
  broadcasts are linked from `/admin/messages`. Session sign-out lives in the
  global site header.

## Routes

### `/admin` — Dashboard Overview

`client/src/features/admin/views/AdminDashboardView.vue` reads
`GET /api/admin/dashboard` and renders:

- **Stats cards:** total users, usable admins (local admin roles resolved
  against live active/unbanned auth identities), recent-user count, and media
  cards (referenced media, total assets, storage bytes, references). The media
  read is bounded by the server read timeout so an unavailable media service
  renders `—` without blocking auth data.
- **Recent users table:** five most recently created users with username, name,
  role badge, and join date. Roles come from `user_roles`; identities/stats come
  from the auth service over HTTP server-side.

### `/admin/users` — User Management

`AdminUsersView.vue` lists users (20/page via `?page=`, ordered newest first)
with a create form (username, name, password; role defaults to `guest`),
Sessions link, Ban/Unban, Verification link, and Remove actions. API mutations
re-check admin role server-side; accounts are created/deleted/banned through the
auth service and roles are written/removed in `user_roles`.

- Removing yourself or the last usable admin is refused (banned, inactive, and
  deleted identities do not count); disabled controls explain why and failures
  render next to the action. Admin role/ban transitions are serialized across
  app replicas by the PostgreSQL fenced admin-transition lease (15 s hold
  budget), and local role/verification cleanup re-checks the fencing token.
- Removal is a soft delete: the username stays reserved and the account moves
  to `/admin/users/deleted`, where an admin can **Delete permanently** to free
  it.
- Bans are timed (1 hour/24 hours/7 days/30 days) and revoke sessions
  immediately.
- The create form’s password minimum comes from auth config.
- A `verified` badge marks identities that confirmed a one-time link (see
  [authentication.md](authentication.md)).

### `/admin/users/:sub/sessions` — Another User’s Sessions

`AdminUserSessionsView.vue` lists one account’s active sessions with public
session ID, client, created, last seen, idle/absolute expiry, client IP, and
user agent. Admin-only APIs revoke one session or **Sign out everywhere**; tokens
never reach browser JavaScript.

### `/admin/auth` — Auth Runtime Settings

`AdminAuthView.vue` edits auth policy from the auth settings API: session
idle/absolute lifetimes, access/capability/account-token lifetimes, session
last-seen interval, clock skew, and password minimum length. Already-issued
sessions and tokens keep their original lifetimes.

### `/admin/sessions` — Sessions

`AdminSessionsView.vue` lists the signed-in admin’s active sessions (public
session ID, client, created, last seen, idle/absolute expiry, current marker),
with **Revoke** and **Sign out other sessions** actions. A `SessionProbe` panel
calls `GET /api/auth/session` to exercise the preserved current-session probe
without exposing tokens.

### `/admin/media` — Media

`AdminMediaView.vue` provides media configuration and background management:

- **Home Page Background:** public image/video uploaded or selected via the
  reusable Upload/Browse picker; picker uploads accept optional freeform tags
  that apply to the new public `library:<assetId>` entry while the background
  target reference stays untagged.
- **Admin Background:** private image/video uploaded or selected via the same
  picker and rendered with a short-lived `media_read_reference` capability.
- **Media Library:** link to `/admin/media/library` for Public/Private tabs,
  search, tags, uploads, and per-card deletion.
- **Media Server Limits:** per-IP rate limits, upload size, quota, capability
  lifetimes, and transform capacity from the media service.

Upload/finalize/derivative-status use the preserved `/api/admin/media/*` routes;
all writes and capability mints enforce admin role and same-origin server-side.

### `/admin/media/library` — Media Library

`AdminMediaLibraryView.vue` splits `library:` references into **Private** and
**Public** tabs with URL-state search, tag filter, and bounded pagination. Each
tab uploads only its own visibility through `media_upload`, displays
namespace-wide tag counts, supports tag create/rename/delete, card assignment,
and per-card deletion. Private cards share one `media_read_namespace`
capability; public cards use public delivery URLs. Cards link to
`/admin/media/asset/:id`.

### `/admin/media/asset/:id` — Asset Detail

`AdminMediaAssetView.vue` shows one referenced asset from its manifest with
visibility-appropriate delivery, tags, derivative status, and pending polling.
Public entries need no capability; private entries mint one
`media_read_asset` capability.

### `/admin/speech` — Speech

`AdminSpeechView.vue` renders service-defined speech settings grouped for
display, phrase-profile create/edit/disable/delete with row-based phrase
editing, and an app-owned active interrupt-profile selector stored in
`site_config.speech_interrupt_profile`. The selector applies to **interrupt
only**; phrase-detection profiles are requested per feature/page through the
capability endpoint. The selector includes **None**, keeps a missing/disabled
current selection visible, and changes new interrupt sessions and reconnects
without restarting app or speech. Server calls map service errors to generic
messages and never stream the management token or raw management responses to
the browser. See [speech-demo.md](speech-demo.md).

### `/admin/messages` — Messages

`AdminMessagesView.vue` exposes message-service administration; all backend
calls use the service token server-side only:

- **Statistics:** the UI separates per-serving-replica values (uptime,
  request/rate-limit/error and email/fan-out/GC counters) from shared
  PostgreSQL database totals (message/delivery state, address/preference/
  tombstone, and email-job counts). Both come from the service stats API,
  bounded by the 3 s read timeout; the exact 15-key counter set is validated
  strictly and labelled with its scope.
- **Settings:** fields generated from the service settings definitions;
  values are validated server-side against each range and sent as a flat numeric
  PATCH map.
- **Maintenance:** retention GC asks for confirmation, triggers
  `POST /api/admin/messages/gc` (202 `{run}`), and polls
  `GET /api/admin/messages/gc` while a run is active. It renders all nine
  counters, trigger/state/timestamps/error code, and distinct completed/
  failed/interrupted copy. A POST timeout or unavailability probes status once
  before reporting failure; polling errors preserve the last known run.
- **Failed email jobs:** a compact paginated list (`GET
  /api/admin/messages/email-jobs`) offers per-row Retry (`POST
  /api/admin/messages/email-jobs/{id}/retry`) and refreshes stats/list after
  retry. Rows never include addresses, tokens, or verification URLs; invalid
  state maps to conflict/409.

Statistics and settings load independently, so one failure shows an inline
error without blanking the other section. An admin service-token 401/403 maps to
a rejected-app-credentials message, not an expired user session. The groups and
moderation views live at `/admin/messages/groups` and
`/admin/messages/moderation`; broadcasts at `/admin/messages/broadcast`. See
[messages.md](messages.md).

### `/admin/settings` — General Settings

`AdminSettingsView.vue` edits the application name stored in
`site_config.site_name` (falling back to `APP_NAME`) and shows read-only
database (PostgreSQL/current-shape) and build stack details without exposing a
filesystem database path.

## Component Architecture

```
client/src/app/router.ts                  ← route table + centralized guards
client/src/components/layout/AdminShell.vue ← collapsible sidebar + mobile drawer
client/src/features/admin/views/          ← dashboard + settings views
client/src/features/auth/views/           ← users, deleted users, user sessions, auth, sessions
client/src/features/media/views/          ← media, library, asset detail
client/src/features/speech/views/         ← speech admin
client/src/features/messages/views/       ← admin messages, groups, moderation, broadcast
```

Views fetch through their feature `api.ts` modules (which call
`client/src/api/client.ts`) and coordinate cross-route state in setup Pinia stores.
There is no server-side rendering of admin views; all authorization and data
validation is enforced by the Go app server endpoints in
[`docs/architecture/api-parity-inventory.md`](../architecture/api-parity-inventory.md).

## Styling

Admin styling uses CSS custom properties in `client/src/app/styles/tokens.css` and
layout/component rules in `client/src/app/styles/base.css` and scoped SFC styles:
dark sidebar tokens, a 900px breakpoint switching the sidebar to a drawer and
admin tables to labeled stacked cards, and a 600px breakpoint tightening page
and header padding. `.table-wrap` keeps dense tables inside the content column.

## Future Extensions

| Feature              | Approach                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| Search               | The auth list API supports `q`/`username`; add a search input to the users view and feature API |
| Chart visualizations | Add a chart dependency to the Vue app and render a dashboard component                          |
