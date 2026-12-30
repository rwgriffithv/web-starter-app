# Media Admin & Library

- **Date:** 2026-12-29
- **Scope:** App-specific media wiring, admin UI, and media upload/delivery flows

## References

- [Media server](../../web-deploy-env/docs/media-server.md) owns the service
  schema, management API, tag normalization/case-folding, search semantics,
  resource bounds, reset procedure, and host verification.
- [API response contracts](../../web-deploy-env/docs/api-response-contracts.md)
  owns exact response/leaf shapes and error codes.
- [API parity inventory](../architecture/api-parity-inventory.md) owns the app
  BFF route table.

## Admin Surfaces

| Surface          | Route                    | Behavior                                                                                                                  |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Media overview   | `/admin/media`           | Home public and admin private background pickers/previews, library link, and media limits form                            |
| Media library    | `/admin/media/library`   | Public/Private tabs, URL-state search/tag/kind filters, pagination, tag management, uploader, cards, delete               |
| Asset detail     | `/admin/media/asset/:id` | One referenced asset from its manifest with visibility-appropriate delivery, tags, derivative status, and pending polling |
| Home background  | `/`                      | Public home background rendered from the `home_background` reference                                                      |
| Admin background | Admin shell              | Private `admin_background` rendered with a short-lived reference capability                                               |
| Speech demo      | `/features/speech`       | Signed-in speech feature (not media)                                                                                      |

The Go API exposes the media routes listed in the
[API parity inventory](../architecture/api-parity-inventory.md), including its
preserved media upload, finalize, derivative-status, and background-status
routes.

All `/api/admin/media/*` calls enforce admin role and same-origin checks in the
Go server; service tokens and the media management client remain server-side.

## Picker and Target Mapping

`src/features/media/components/MediaPicker.vue` (with media components under
`src/features/media/`) provides Upload/Browse selection for the two background
targets:

- `home` is public (`home_background` reference) and allows public image/video.
- `admin` is private (`admin_background` reference) and allows private
  image/video.

`src/lib/media-admin-types.ts` owns the single target→visibility/key mapping.

- **Upload tab:** validates GIF/SVG/kind in the browser, streams the file to
  `POST /api/admin/media/upload?target=home|admin` with progress, receives
  `{assetId}`, then posts JSON to `POST /api/admin/media/finalize` with
  `{assetId, target}`. Picker uploads create an untagged
  `library:<assetId>` reference; tag it later from its library card. Target
  writes send `tags: []`, so repointing a background never inherits previous
  target tags.
- **Browse tab:** searches the app library through the picker API scoped
  server-side to the target visibility and allowed kinds (`image`/`video`), with
  filename query, kind toggles, single-tag filter, and bounded pagination. Tag
  options use the paginated searchable tag list and refresh when the Browse tab
  opens so deleted tags disappear. Selection re-checks admin, target
  visibility, allowed kinds, asset existence/liveness, and a live matching
  `library:<assetId>` reference before rewriting only the target reference with
  `tags: []`. It never clones assets or changes visibility, and rejection
  leaves the old target untouched.

### Upload and finalize ownership

`POST /api/admin/media/upload` stages only an asset and returns `{assetId}`; no
references are written at that step. `POST /api/admin/media/finalize` owns
publishing:

1. Verifies admin role and same-origin.
2. Validates immutable visibility and allowed kinds against the target.
3. Writes the library reference, then the target reference with `tags: []` (or
   the library publication for library uploads). Picker uploads leave the
   library reference untagged.
4. Handles idempotence, rollback/cleanup, and structured errors.

On a finalize timeout or network failure, the picker calls the bounded read-only
reconcile endpoint (`POST /api/admin/media/picker/reconcile`) and reports success
only when the target points at the uploaded asset and the matching library
reference exists with the expected (empty for picker uploads) tags. Otherwise it
shows an ambiguous failure and refreshes so the user can inspect before
retrying.

### Admin background shell refresh

`AdminShell` and `/admin/media` share `useAdminBackgroundStore` in
`src/features/media/store.ts`. Successful admin-target uploads, library
selections, and removals on `/admin/media` reload the store from
`GET /api/admin/backgrounds`, which mints a fresh short-lived private
capability; the persistent shell background and the page preview update or clear
in place without a document reload. Home-background and media-settings changes
remain page-local. The admin shell calls `load()` on mount and `reset()` on
unmount, aborting in-flight requests and clearing private state and
capabilities. Stale responses cannot overwrite newer loads.

## Library Management

`/admin/media/library` separates Public and Private views with URL state
(`src/features/media/params.ts`):

- **Visibility tabs:** each tab lists only references matching that visibility;
  uploads use the tab’s visibility through `media_upload`.
- **Search/filter/pagination:** filename query, allowed kinds, single tag filter,
  and bounded pagination/cursor state.
- **Tags:** tag create, rename, delete, search, pagination, and per-card
  assignment/removal. Counts are labeled “namespace-wide” because they count
  live references carrying the tag across both tabs in the app namespace.
  Deletion confirms memberships are removed while references stay. Assignments
  replace only reference tags, leaving asset lifecycle timestamps untouched.
- **Card tag editor:** each card displays its assigned tags once. Clicking
  `Edit tags` adds a remove `×` control to those displayed chips in place
  instead of duplicating them in a second draft list; newly entered tags join
  the same list. The admin types one tag name at a time and commits it with
  Enter or `Add tag`; commas, semicolons, and other punctuation are literal
  characters inside a tag name. Save also commits any remaining input as one
  tag. Surrounding whitespace is trimmed for chip display only and blank input
  is ignored; the browser never folds case or applies Unicode normalization.
  Names matching an existing tag are reused by the media server, and missing
  tag definitions are created on save. Removing a chip and saving detaches that
  tag; clearing all chips and saving clears the reference’s tags. The open draft
  survives external card refreshes, Cancel discards it, and a failed save keeps
  the draft and shows the mapped error. The inline help text documents
  one-at-a-time entry, reuse/create on save, removal, and the 32-tag limit.
- **Delete:** after browser confirmation, deletes only the
  `library:<assetId>` reference. Deleting an already-absent reference succeeds
  idempotently; ambiguous timeouts are reconciled with a bounded reference read.
  It never deletes the asset itself; unreferenced assets follow the media
  service retention policy.

Tag-name grammar, normalization, Unicode folding, literal substring search,
filter semantics, limits, and error codes are owned by the
[media server docs](../../web-deploy-env/docs/media-server.md). The app forwards
raw typed names, including literal commas and semicolons, and does not duplicate
those rules.

## Delivery and Capabilities

Display metadata (kind, MIME, planned derivative files, dimensions, durations,
sizes, derivative statuses) comes from the server-side media manifest API, not
from reference payloads. The filename crosses upload as base64url
(`X-Filename-B64`) so non-Latin names are stored without renaming; displayed
`originalName` is unchanged for users.

The Go app server fetches manifests from the media management API and validates
every field with strict runtime checks. Client-safe helpers in
`src/lib/media-manifest.ts` and `src/lib/media-delivery.ts` map the manifest
into delivery views; Vue components (`MediaPicture`, `MediaVideo`, `MediaAudio`)
render URLs built from capability-scoped data or public URL builders. Manifests
contain file names only — never URLs, tokens, or paths.

- Private background and library capabilities are minted by the Go server with
  the live `private_url_ttl` cap (app requests at most 600 seconds). Status
  polling reuses the initial grant and never mints replacements; an open page
  beyond that lifetime needs a reload.
- Capabilities are never placed in cookies or logged. Browser components call
  only same-origin app status endpoints and never call media management or
  capability APIs directly.
- `MediaBackground` labels its child slot (`media-background-picture` or
  `media-background-video`) and preview status slot; styles remain parent-owned
  under those hooks. `MediaPicture`/`MediaVideo` keep internal markup, and
  `MediaVideo` exposes `media-video-background` and `media-video-player`
  variant classes.
- Page backgrounds are LCP candidates: `MediaBackground` sets
  `fetchpriority="high"` only for the `page` variant's image or video poster.
  Preview variants and all other media keep the browser's default priority so
  thumbnails and previews do not compete with critical JS/CSS or route/API
  readiness. Page backgrounds use the large viewport height so mobile browser
  chrome showing or hiding does not rescale the cover image during scroll.
- `MediaVideo` polls pending derivatives through a bounded composable that
  pauses while user-initiated playback is active; decorative autoplaying
  backgrounds continue refreshing so they adopt ready sources. Audio uses Ogg
  Opus then AAC-LC M4A; video uses AV1+Opus WebM then H.264 MP4 with a JPEG
  poster baseline and AVIF/WebP/JPEG poster overlay; originals are never primary
  UI playback.

### Upload rate limits

`POST /api/admin/media/upload-capability` applies a per-admin fixed-window
limit before minting using `MEDIA_UPLOAD_CAPABILITIES_PER_USER` per
`MEDIA_UPLOAD_WINDOW_MS`; defaults and units are owned by
[`.env.example`](../../.env.example). Bulk library selection uses this limit;
a file whose capability request returns `429` shows “Too many uploads. Try again
in a minute.” while other files proceed. Exceeding the limit returns `429` with
`Retry-After`. Guests are refused. The capability is single-use (bound by
`jti`), scoped to `max_bytes`/`visibility`/optional `kind`, and validated by the
media service on every tus request. The media service’s per-IP limits remain a
backstop.

## Media Server Limits Form

The overview page reads effective settings through the Go server. If the media
service is unreachable it renders “Media service unavailable” instead of
failing the page. The form is driven by the service’s setting definitions,
defaults, ranges, and units (rate limits, upload size, quota, capability
lifetimes, transform capacity, duration/edge limits, retention). Saving sends
only validated numeric `setting_*` fields through the admin settings PATCH
route.

## Development Commands

```bash
npm run dev          # Vite + Go app server + present media/auth/message services + best-effort seed
npm run dev:app      # Go app server + Vite only
npm run media:dev    # media service only
```
