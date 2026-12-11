# Admin Dashboard

- **Date:** 2026-06-29 (updated 2026-12-06)
- **Scope:** Admin panel routes, sidebar layout, and page descriptions

## Overview

The admin dashboard is a set of protected routes under `/admin`. Access is controlled at the layout level — all routes within `/admin/*` require a valid admin session. Unauthenticated users are redirected to `/login`.

## Layout

The admin layout (`src/app/admin/layout.tsx`) provides:

- **Guard** — Calls `isAdmin()`; redirects to `/login` if not authenticated
- **Sidebar** — Dark-themed navigation panel with links to Dashboard, Users, Sessions, Auth, Media, Settings
- **Back to Site** — Link at the top of the sidebar to return to the public site
- Session controls (user marker + sign-out) live in the global site header, which stays visible above the admin panel; the sidebar has none.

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
│  │  Settings│  │                      │ │
│  │          │  │                      │ │
│  │  ← Site  │  │                      │ │
│  └──────────┘  └──────────────────────┘ │
└─────────────────────────────────────────┘
```

## Routes

### `/admin` — Dashboard Overview

The main dashboard page (`src/app/admin/page.tsx`) renders:

**Stats Cards** — Three summary metrics:

| Metric | Query |
|---|---|
| Total Users | Auth service stats (`GET /auth/api/v1/stats`) |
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

Paginated user list (`src/app/admin/users/page.tsx`, 20/page via `?page=`) ordered by creation date (descending), plus a create-user form (username, name, password; role defaults to `guest`) and per-row Ban/Unban, Verification link, and Remove actions. Mutations are Server Actions (`actions.ts`) that re-check `isAdmin()`; the account is created/deleted/banned in the auth service and the app role is written/removed in `user_roles`. Removing your own account or the last usable admin is refused (banned, inactive, and deleted identities do not count as usable), and the row shows an inline explanation on the disabled self-action controls; other rule failures render the Server Action error next to the button. Removal is a soft delete: the username stays reserved and the account moves to `/admin/users/deleted`, where an admin can **Delete permanently** to free the username (the create form explains the reservation). Bans are always timed (1 hour/24 hours/7 days/30 days). A `verified` badge marks identities that confirmed a one-time verification link (see [authentication.md](authentication.md)).

### `/admin/auth` — Auth Runtime Settings

Editable auth policy (`src/app/admin/auth/page.tsx`) backed by the auth service settings API: token lifetimes, password minimum length, rate limits, and audit retention. The form groups the service-defined settings by area (token lifetimes, password policy, rate limits, audit) and re-checks `isAdmin()` before saving; already-issued tokens keep their minted lifetimes.

### `/admin/sessions` — Sessions

Active sessions for the signed-in admin (`src/app/admin/sessions/page.tsx`), listed from `GET /auth/api/v1/sessions` and revoked with `DELETE /auth/api/v1/sessions/:familyId` through a Server Action that re-checks `isAdmin()`. A client panel calls `GET /api/auth/session` (introspection probe) and `POST /api/auth/refresh` (rotate both cookies) so the app's session routes are exercised without exposing tokens to the browser.

### `/admin/media` — Media

Media configuration (`src/app/admin/media/page.tsx`) with Server Actions for:

- **Home Page Background** — public image/video uploaded to the media service
- **Admin Background** — private image/video, served through signed URLs
- **Media Server Limits** — per-IP rate limits, upload size, quota, and transform capacity from the media service

### `/admin/settings` — General Settings

General configuration (`src/app/admin/settings/page.tsx`):

- **Application Name** — stored in `site_config` (`site_name`), falling back to `config.siteName` (`APP_NAME`)
- Read-only details for the database path and build stack

## Component Architecture

```
admin/layout.tsx          ← Server Component (guard + sidebar)
  ├── admin/page.tsx      ← Server Component (stats + recent users)
  ├── admin/users/page.tsx ← Server Component (user list + actions)
  ├── admin/sessions/page.tsx ← Server Component (session list + client controls)
  ├── admin/auth/page.tsx ← Server Component (auth settings + client form)
  ├── admin/media/page.tsx ← Server Component (media settings + client forms)
  └── admin/settings/page.tsx ← Server Component (general settings + client form)
```

All admin pages are Server Components. The media page renders leaf Client Components (`BackgroundUploader`, `media-forms.tsx`), and the settings page renders `settings-forms.tsx`; data fetching and mutations stay on the server.

## Styling

The admin panel uses CSS custom properties scoped to the `.admin-layout` and `.admin-sidebar` classes in `globals.css`:

| Variable | Value | Usage |
|---|---|---|
| `--color-sidebar` | `#1e293b` | Dark sidebar background |
| `--color-sidebar-text` | `#cbd5e1` | Sidebar link text |
| `--color-sidebar-active` | `#ffffff` | Active/hover link text |

## Future Extensions

| Feature | Approach |
|---|---|
| Search | The auth list API supports `q`/`username`; wire a search form to it |
| Chart visualizations | Client Component with chart library |
