# Media Admin & Library

- **Date:** 2026-12-30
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
| Media overview   | `/admin/media`           | Home public and admin mixed-visibility browse background pickers/previews, library link, and media limits form            |
| Media library    | `/admin/media/library`   | Public/Private tabs, URL-state search/tag filters, pagination, tag management, uploader, cards, delete                    |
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

`client/src/features/media/components/MediaPicker.vue` (with media components under
`client/src/features/media/`) provides Upload/Browse selection for the two background
targets:

- `home` is public (`home_background` reference): uploads and browse/selection
  allow public image/video only.
- `admin` uses `admin_background` but has separate upload and browse policies:
  uploads are private-only, while Browse/selection covers both public and
  private image/video.

Go handlers own target enforcement, including reference keys, upload
visibility, browse allowed visibilities, and selection/reconcile validation.
`MediaPicker.vue` owns display labels and filter options derived from its
target prop; `client/src/lib/media-admin-types.ts` owns only client-safe shared types
and bounds, not target policy.

- **Upload tab:** validates GIF/SVG/kind in the browser and offers the shared
  freeform tag editor above the file input. Committing a tag (Enter or
  `Add tag`) creates or reuses its definition through the idempotent tag-create
  endpoint; chips carry server IDs. Any remaining input is resolved before the
  upload starts, and the resolved tag IDs are snapshotted for that upload. The
  file streams to `POST /api/admin/media/upload?target=home|admin` with
  progress (the Go handler forwards it through the media service's
  first-party chunk protocol with a service-principal `Idempotency-Key`),
  receives `{assetId}`, then posts JSON to
  `POST /api/admin/media/finalize` with `{assetId, target, tagIds}`. Those tags
  apply only to the new `library:<assetId>` reference; the target reference is
  written with `tagIds: []`, so the background stays untagged and repointing
  never inherits previous target tags. The draft clears after successful
  finalize or confirmed reconcile and stays after any error. The draft survives
  Upload/Browse tab switches, while the editor, tabs, and file input lock during
  tag creation, upload, finalize, or reconcile.
- **Browse tab:** searches the app library through the picker API with filename
  query, kind toggles (`image`/`video`), single-tag filter, and bounded
  pagination. Home browse is fixed to public media with no visibility filter.
  Admin browse covers public and private media by default (`All`) and adds a
  labeled server-side `Visibility` filter (`All`/`Public`/`Private`); a
  visibility-only filter activates Clear filters and active-filter empty copy,
  and Clear filters resets visibility to `All`. Tag options use the paginated
  searchable tag list and refresh when the Browse tab opens so deleted tags
  disappear. Selection re-checks admin, the target's allowed visibility set,
  allowed kinds, asset existence/liveness, and a live matching
  `library:<assetId>` reference whose visibility and kind match the asset
  before rewriting only the target reference with `tagIds: []`. It never clones
  assets or changes visibility, and rejection leaves the old target untouched.
  A public asset selected for the admin background stays `visibility=public`
  and can remain anonymously reachable at its public media URL while it is
  live; admin preview and shell delivery still use the private capability path.

### Upload and finalize ownership

`POST /api/admin/media/upload` stages only an asset and returns `{assetId}`; no
references are written at that step. `POST /api/admin/media/finalize` owns
publishing:

1. Verifies admin role and same-origin.
2. Validates immutable visibility and allowed kinds against the target's upload
   visibility (`home` public, `admin` private); an admin public staged asset is
   rejected and cannot be finalized for the admin target.
3. Writes the library reference with the requested `tagIds` (default `[]` when
   absent), then for picker uploads writes the target reference with
   `tagIds: []`.
4. Handles idempotence, rollback/cleanup, and structured errors. Idempotent
   finalize requires the library reference to match the uploaded asset,
   visibility, and exact tag ID set.

On a finalize timeout or network failure, the picker calls the bounded read-only
reconcile endpoint (`POST /api/admin/media/picker/reconcile`) with the same
`tagIds` snapshot. Reconcile stays bound to upload visibility only (`home`
public, `admin` private) and reports success only when the target and matching
library reference point at the uploaded asset with matching kind/visibility and
exact tag IDs. Otherwise it shows an ambiguous failure and refreshes so the user
can inspect before retrying.

### Admin background shell refresh

`AdminShell` and `/admin/media` share `useAdminBackgroundStore` in
`client/src/features/media/store.ts`. Successful admin-target uploads, library
selections, and removals on `/admin/media` reload the store from
`GET /api/admin/backgrounds`, which mints a fresh short-lived private
capability; the persistent shell background and the page preview update or clear
in place without a document reload. Home-background and media-settings changes
remain page-local. The admin shell calls `load()` on mount and `reset()` on
unmount, aborting in-flight requests and clearing private state and
capabilities. Stale responses cannot overwrite newer loads.

## Library Management

`/admin/media/library` separates Public and Private views with URL state
(`client/src/features/media/params.ts`):

- **Visibility tabs:** each tab lists only references matching that visibility;
  uploads use the tab’s visibility through `media_upload`.
- **Search/filter/pagination:** filename query, single tag filter, and bounded
  offset pagination.
- **Tags:** tag create, rename, delete, search, pagination, and per-card
  assignment/removal. Creating a tag whose normalized name already exists
  reuses that definition idempotently and reports “Tag ready.” Counts are
  labeled “namespace-wide” because they count live references carrying the tag
  across both tabs in the app namespace. Deletion confirms memberships are
  removed while references stay; it is the only path that deletes tag
  definitions. Assignments replace only reference tags, leaving asset lifecycle
  timestamps untouched.
- **Card tag editor:** each card displays its assigned tags once. Clicking
  `Edit tags` adds a remove `×` control to those displayed chips in place
  instead of duplicating them in a second draft list; newly entered tags join
  the same list. The admin types one tag name at a time and commits it with
  Enter or `Add tag`; commas, semicolons, and other punctuation are literal
  characters inside a tag name. Committing a tag creates or reuses its
  definition immediately, so chips carry real tag IDs and names; definitions
  created by a draft stay in the Tags panel even if the draft is canceled or
  saving fails. Save also commits any remaining input first, then sends only
  `tagIds`. Surrounding whitespace is trimmed, blank input is ignored, exact
  display-name duplicates are suppressed, and the browser never splits on
  punctuation, folds case, or applies Unicode normalization. Removing a chip
  and saving detaches that tag without deleting its definition; clearing all
  chips and saving clears the reference’s tags. The open draft survives
  external card refreshes, Cancel discards it, and a failed save keeps the
  draft and shows the mapped error. A save rejected for a deleted tag ID keeps
  the draft and asks the user to remove the unavailable tag or cancel and
  reopen to refresh. The inline help text documents one-at-a-time entry,
  immediate definition creation/reuse, definition persistence, removal, and
  the 32-tag limit.
- **Library uploader:** the upload form renders the same freeform tag editor
  above the file input. Tags are created/reused on chip Add and apply to every
  accepted file in one selection. File validation runs before resolving any
  pending tag input, so a rejected-only selection creates no tag. The resolved
  tag IDs are snapshotted per selection, and the file input and tag editor lock
  while that selection is being prepared or its batch is queued or active. The
  draft clears only when every selected file was accepted and every accepted
  file publishes; any rejected file or upload/finalize failure keeps the draft.
  Accepted files request a `media_upload` capability without a `ttl` override,
  then upload directly to the media service's `/media/uploads` chunk protocol
  through `client/src/features/media/api.ts`: create, server-sized chunk `PUT`
  with WebCrypto SHA-256, `GET` status resume after retryable chunk failures,
  async `complete` with bounded `finishing` polling honoring `Retry-After`,
  and best-effort `DELETE` cleanup of active sessions on abort/error. The
  uploader shows progress/error rows and uses explicit media error mapping.
- **Delete:** after browser confirmation, deletes only the
  `library:<assetId>` reference. Deleting an already-absent reference succeeds
  idempotently; ambiguous timeouts are reconciled with a bounded reference read.
  It never deletes the asset itself; unreferenced assets follow the media
  service retention policy.

Tag-name grammar, normalization, Unicode folding, literal substring search,
filter semantics, limits, and error codes are owned by the
[media server docs](../../web-deploy-env/docs/media-server.md). The browser sends
typed names only to the tag definition create/reuse endpoint (including literal
commas and semicolons) and does not duplicate those rules; reference assignment
and upload finalize/reconcile carry tag IDs only.

## Delivery and Capabilities

Display metadata (kind, MIME, planned derivative files, dimensions, durations,
sizes, derivative statuses) comes from the server-side media manifest API, not
from reference payloads. The filename crosses upload as base64url
(`X-Filename-B64`) so non-Latin names are stored without renaming; displayed
`originalName` is unchanged for users.

The Go app server fetches manifests from the media management API and validates
every field with strict runtime checks. Client-safe helpers in
`client/src/lib/media-manifest.ts` and `client/src/lib/media-delivery.ts` map the manifest
into delivery views; Vue components (`MediaPicture`, `MediaVideo`, `MediaAudio`)
render URLs built from capability-scoped data or public URL builders. Manifests
contain file names only — never URLs, tokens, or paths.

- Private background and library capabilities are minted by the Go server with
  the live `private_url_ttl` cap (app requests at most 600 seconds). Status
  polling reuses the initial grant and never mints replacements; an open page
  beyond that lifetime needs a reload.
- Capabilities are never placed in cookies or logged. Browser components
  never call media management APIs or read capability tokens; the library
  uploader feature API sends the short-lived upload capability to
  `/media/uploads`, while delivery/status reads use same-origin app endpoints.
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

### Upload ceiling

The app-server config owns `MEDIA_UPLOAD_TIMEOUT` (default 10m). Both
`/api/admin/media` and `/api/admin/media/library` page payloads include
required positive integer `uploadTimeoutMs`. The background-upload XHR uses it
as the server-enforced request timeout; the capability chunk uploader uses it
as the overall create/chunk/complete/poll budget. The background upload handler
uses the same configured timeout for the media-service chunk-protocol call and
extends connection read/write deadlines to that timeout plus 30s headroom; the
headroom is only deadline slack, not extra transfer allowance. Uploads requiring
more than the configured limit are unsupported and report a clear timeout
error. Invalid timeout configuration fails app startup; names and comments are
documented in [`.env.example`](../../.env.example), defaults and validation are
owned by `server/internal/config`, and the architecture inventory lives in
[`overview.md`](../architecture/overview.md). Media-owned chunk/session bounds
(`MEDIA_UPLOAD_CHUNK_BYTES`, stall/request/finish/lease/session TTLs) are
documented in the [media server docs](../../web-deploy-env/docs/media-server.md).

### Upload rate limits

`POST /api/admin/media/upload-capability` applies a per-admin fixed-window
limit before minting using `MEDIA_UPLOAD_CAPABILITIES_PER_USER` per
`MEDIA_UPLOAD_WINDOW_MS`; defaults and units are owned by
[`.env.example`](../../.env.example). Bulk library selection uses this limit;
a file whose capability request returns `429` shows “Too many uploads. Try again
in a minute.” while other files proceed. Exceeding the limit returns `429` with
`Retry-After`. Guests are refused. Request `ttl` is optional; when supplied it
must be an integer in 88500–172800 seconds (default 90000) so the capability
outlives the media session TTL plus finish/retry window, otherwise the request
is `400 invalid_request_body`. The capability is bound to one upload session
through its `jti` idempotency key, scoped to `max_bytes`/`visibility`/optional
`kind`, and validated by the media service on every chunk-protocol request.
Response status is `{uploadId,state,offset,length,chunkSize,expiresAt,assetId?,
error?}`; media per-principal session/byte-rate limits and the per-IP request
limiter remain backstops.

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
npm run dev          # Vite + Go app server + configured media/auth/message services + best-effort seed
npm run dev:app      # Go app server + Vite only
npm run media:dev    # media service only
```
