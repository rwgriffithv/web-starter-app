# Admin Dashboard

- **Date:** 2026-12-19
- **Scope:** Admin panel routes, sidebar layout, and page descriptions

## Overview

The admin dashboard is a set of protected routes under `/admin`. Access is controlled at the layout level — all routes within `/admin/*` require a valid admin session. Unauthenticated users are redirected to `/login`.

## Layout

The admin layout (`src/app/admin/layout.tsx`) provides:

- **Guard** — Calls `isAdmin()`; redirects to `/login` if not authenticated
- **Admin shell** (`admin-shell.tsx`, a Client Component) — Wraps the page in a collapsible sidebar and its toggle:
  - At 900px and wider the sidebar is inline; the **Admin menu** toggle collapses or restores it.
  - Below 900px it is an overlay drawer scoped to the admin area (it never covers the global site header or footer), closed by default. The scrim, the sidebar close button, Escape, or following a link closes it, and the page content is `inert` while it is open.
- **Sidebar** — Dark-themed navigation panel with links to Dashboard, Users, Sessions, Auth, Media, Library, Speech, Messages, and Settings, plus **Back to Site**
- Session controls (sign-out) live in the global site header, which stays visible above the admin panel; the sidebar has none. The user marker is a floating translucent-white chip just below the header, left-aligned with the site name; it is hidden on admin routes so it cannot cover the sidebar heading or the Admin menu toggle.

```
┌─────────────────────────────────────────┐
│  ┌──────────┐  ┌──────────────────────┐ │
│  │          │  │                      │ │
│  │  Admin   │  │  Dashboard           │ │
│  │  Panel   │  │  Description text    │ │
│  │          │  │                      │ │
│  │  ►Dashboard│  │  [Stats Cards]       │ │
│  │  Users   │  │                      │ │
│  │  Auth    │  │  Recent Users Table  │ │
│  │  Media   │  │                      │ │
│  │  Speech  │  │                      │ │
│  │  Settings│  │                      │ │
│  │          │  │                      │ │
│  │  ← Site  │  │                      │ │
│  └──────────┘  └──────────────────────┘ │
└─────────────────────────────────────────┘
```

Below 900px, admin data tables render as labeled stacked cards (each cell carries its column name in `data-label`); at wider sizes they remain tables inside a `.table-wrap` container so a dense table scrolls within the content column instead of the page.

## Routes

### `/admin` — Dashboard Overview

The main dashboard page (`src/app/admin/page.tsx`) renders:

**Stats Cards** — Three summary metrics:

| Metric | Query |
|---|---|
| Total Users | Auth service stats (`GET /auth/api/v1/admin/stats`) |
| Usable Admins | `countUsableAdmins()` — local admin rows resolved against live, active, unbanned auth identities |
| Recent Users | Count of last 5 users from the auth service |

**Media Service Cards** — Four additional cards from `getMediaStats()`:

| Metric | Source |
|---|---|
| Referenced Media | `storage.media` — assets kept live by a reference |
| Total Assets | `storage.assets` — all asset rows, referenced or not |
| Storage Used | `storage.bytes`, formatted as bytes |
| References | `references` |

The media read is bounded by `MEDIA_READ_TIMEOUT_MS` (3 seconds) and settled
with `Promise.allSettled`, so an unavailable media service renders `—` on those
four cards without blocking the auth data.

**Recent Users Table** — The 5 most recently created users, showing:

| Column | Data |
|---|---|
| Username | `user.username` |
| Name | `user.name` |
| Role | Badge with admin/guest styling |
| Joined | Formatted date from `user.createdAt` |

Identities and stats are fetched from the auth service over HTTP in the Server Component; roles are read from the local `user_roles` table. Media stats are optional and fetched independently.

### `/admin/users` — User Management

Paginated user list (`src/app/admin/users/page.tsx`, 20/page via `?page=`) ordered by creation date (descending), plus a create-user form (username, name, password; role defaults to `guest`) and per-row Sessions link, Ban/Unban, Verification link, and Remove actions. Mutations are Server Actions (`actions.ts`) that re-check `isAdmin()`; the account is created/deleted/banned in the auth service and the app role is written/removed in `user_roles`. Removing your own account or the last usable admin is refused (banned, inactive, and deleted identities do not count as usable), and the row shows an inline explanation on the disabled self-action controls; other rule failures render the Server Action error next to the button. Removal is a soft delete: the username stays reserved and the account moves to `/admin/users/deleted`, where an admin can **Delete permanently** to free the username (the create form explains the reservation). Bans are always timed (1 hour/24 hours/7 days/30 days) and revoke the account's sessions immediately. A `verified` badge marks identities that confirmed a one-time verification link (see [authentication.md](authentication.md)).

### `/admin/users/[sub]/sessions` — Another User's Sessions

Lists one account's active sessions (`getUser`, `listUserSessions`) with public
session ID, client, created, last seen, idle/absolute expiry, client IP, and
user agent. Server Actions (`[sub]/sessions/actions.ts`) re-check `isAdmin()`:
one session is revoked with `DELETE /auth/api/v1/admin/users/{sub}/sessions/{id}`,
and **Sign out everywhere** calls
`POST /auth/api/v1/admin/users/{sub}/sessions/revoke-all`. Tokens never reach
browser JavaScript.

### `/admin/auth` — Auth Runtime Settings

Editable auth policy (`src/app/admin/auth/page.tsx`) backed by the auth service settings API: session idle/absolute lifetimes, access/capability/account-token lifetimes, session last-seen interval, clock skew, and password minimum length. The form renders the service-defined settings and re-checks `isAdmin()` before saving; already-issued sessions and tokens keep their original lifetimes.

### `/admin/sessions` — Sessions

Active sessions for the signed-in admin (`src/app/admin/sessions/page.tsx`), listed from `GET /auth/api/v1/sessions` with public session ID, client, created, last seen, idle/absolute expiry, and a current marker. Revoke one with `DELETE /auth/api/v1/sessions/{id}` or **Sign out other sessions** with `POST /auth/api/v1/sessions/revoke-others`; every action re-checks `isAdmin()`. A client panel calls `GET /api/auth/session` (current-session probe) so the app's session route is exercised without exposing tokens to the browser.

### `/admin/media` — Media

Media configuration (`src/app/admin/media/page.tsx`) with Server Actions, the reusable picker, and upload/finalize route handlers for:

- **Home Page Background** — public image/video uploaded or selected from the public library with the reusable Upload/Browse picker; picker uploads also create a public `library:<assetId>` entry with optional tags
- **Admin Background** — private image/video uploaded or selected from the private library with the reusable Upload/Browse picker and rendered with a short-lived `media_read_reference` capability
- **Media Library** — link to `/admin/media/library` for the Public and Private library tabs, filename/tag search, tag management, uploads, and per-card deletion
- **Media Server Limits** — per-IP rate limits, upload size, quota, capability lifetimes, and transform capacity from the media service

### `/admin/media/library` — Media Library

Splits the app's `library:` references into **Private** and **Public** tabs with
URL-state search, tag filter, and bounded pagination. Each tab uploads only its
own visibility through `media_upload`, displays namespace-wide tag counts, and
supports tag create/rename/delete, card tag assignment, and per-card deletion.
Private cards share one `media_read_namespace` capability; public cards use
public delivery URLs without a private capability. Each item links to
`/admin/media/asset/[id]`, which shows public entries without capabilities and
mints a single `media_read_asset` capability for private entries.

### `/admin/speech` — Speech

Speech configuration (`src/app/admin/speech/page.tsx`) backed by the speech service management API: service-defined settings grouped for display, phrase-profile create/edit/disable/delete with a row-based phrase editor (add/remove/order, counts, presets, duplicate hint), and an app-owned active interrupt-profile selector stored in `site_config.speech_interrupt_profile`. The selector applies to **interrupt only**; phrase-detection profiles are requested per feature/page through the capability endpoint and are not globally selected, so no phrases selector appears. The selector includes **None**, keeps a missing or disabled current selection visible, and changes new interrupt sessions and reconnects without an app or speech restart. Reads are bounded and independent; Server Actions re-check `isAdmin()`, map service failures to generic messages, and never stream the management token or raw management responses to the browser. See [speech-demo.md](speech-demo.md).

### `/admin/messages` — Messages

Message service administration (`src/app/admin/messages/page.tsx`) behind the
admin layout guard, with every Server Action re-checking `isAdmin()` and all
backend calls using the service token server-side only:

- **Statistics** — uptime, request/rate-limit counters, message/delivery state
  counts, address/preference/tombstone counts, and email-job state counts from
  the service stats API, bounded by the 3 s read timeout.
- **Settings** — fields are generated from the service's settings definitions
  (no hardcoded key list). Inputs are validated server-side with strict
  `/^-?\d+$/` plus each definition's range and sent as a flat numeric PATCH map;
  invalid values return a friendly validation error.
- **Maintenance** — retention GC asks for confirmation, validates the
  `{ result }` envelope, and renders delivery/message/email-job/tombstone and
  verification-hash counts. The client budget is 12 s, below the service's 15 s
  write timeout; timeout or mid-call transport failure reports that cleanup may
  have been partially applied. Email-job retry is not exposed because the
  service has no failed-job listing endpoint (deferred).

Stats and settings load independently, so one failure shows an inline error
without blanking the other section. An admin service-token 401/403 maps to a
rejected-app-credentials message, never an expired user session. See
[messages.md](../features/messages.md).

### `/admin/settings` — General Settings

General configuration (`src/app/admin/settings/page.tsx`):

- **Application Name** — stored in `site_config` (`site_name`), falling back to `config.siteName` (`APP_NAME`)
- Read-only details for the database path and build stack

## Component Architecture

```
admin/layout.tsx          ← Server Component (guard + background)
  └── admin/admin-shell.tsx ← Client Component (collapsible sidebar + mobile drawer)
        ├── admin/page.tsx      ← Server Component (stats + recent users)
        ├── admin/users/page.tsx ← Server Component (user list + actions)
        ├── admin/users/[sub]/sessions/page.tsx ← Server Component (another user's sessions)
        ├── admin/sessions/page.tsx ← Server Component (session list + client probe)
        ├── admin/auth/page.tsx ← Server Component (auth settings + client form)
        ├── admin/media/page.tsx ← Server Component (background pickers, settings, and forms)
        ├── admin/media/library/page.tsx ← Server Component (Public/Private tabs, tags, filters, uploader, cards)
        ├── admin/media/asset/[id]/page.tsx ← Server Component (asset detail and delivery)
        ├── admin/speech/page.tsx ← Server Component (speech settings + profile forms)
        ├── admin/messages/page.tsx ← Server Component (message stats + settings/GC client forms)
        └── admin/settings/page.tsx ← Server Component (general settings + client form)
```

All admin pages are Server Components. `AdminShell` is the admin chrome Client Component that owns only the sidebar/drawer state; the media page renders leaf Client Components (`BackgroundUploader`, `media-forms.tsx`), the library page renders `MediaTagFilter`, `MediaTagEditor`, `LibraryUploader`, and `MediaLibraryGrid` leaves, the messages page renders `message-settings-form.tsx` and `gc-form.tsx`, and the settings page renders `settings-forms.tsx`. Data fetching and mutations stay on the server.

## Styling

The admin panel uses CSS custom properties scoped to the `.admin-layout` and `.admin-sidebar` classes in `globals.css`:

| Variable | Value | Usage |
|---|---|---|
| `--color-sidebar` | `#1e293b` | Dark sidebar background |
| `--color-sidebar-text` | `#cbd5e1` | Sidebar link text |
| `--color-sidebar-active` | `#ffffff` | Active/hover link text |

The responsive rules live in `globals.css`: 900px switches the sidebar between inline and drawer and turns admin tables into labeled cards; 600px tightens page and header padding. `.table-wrap` keeps a dense table inside the content column at any width, `.user-overlay` places the floating header chip, and `.user-marker` styles it.

## Future Extensions

| Feature | Approach |
|---|---|
| Search | The auth list API supports `q`/`username`; wire a search form to it |
| Chart visualizations | Client Component with chart library |
