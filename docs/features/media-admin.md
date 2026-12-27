# Media in the Admin Panel

- **Date:** 2026-12-27
- **Scope:** How `web-starter-app` uses the shared media service (`web-deploy-env/media-server`) for image, video, audio, tags/search, and the admin media picker/library.
- **References:** [media server](../../web-deploy-env/docs/media-server.md) owns the service schema, management API, tag normalization/case-folding rules, search semantics, resource bounds, reset procedure, and host verification. [API response contracts](../../web-deploy-env/docs/api-response-contracts.md) owns exact response/leaf shapes and error codes. This page covers only the app-specific wiring, UI, and Server Actions.

## Data initialization and current shape

The media service initializes its current schema at startup (`CREATE TABLE IF NOT EXISTS`). Schema, storage, and startup details live in the [media service docs](../../web-deploy-env/docs/media-server.md#storage-layout). Breaking schema changes require an operator current-shape media data reset: recreate the media data directory (which wipes `media.db` references, tags, and blobs), redeploy, re-upload media, and re-establish library and background references through app flows. No migration, backfill, legacy-shape detection, or compatibility logic runs in the app or service.

## What the admin can do

Admin → Media (`/admin/media`) exposes the media controls:

| Control | Behavior |
|---|---|
| **Home Page Background** | Use the reusable Upload/Browse picker to upload a public image or muted video, or select an existing public library item. Stored as `visibility=public`; picker uploads also create the same-visibility `library:<assetId>` entry with optional tags. |
| **Admin Background** | Use the picker for a private image or muted video. Stored as `visibility=private`; reads use `media_read_reference`. |
| **Media Library** | Separate **Private** and **Public** tabs at `/admin/media/library`. Each tab lists and uploads only its own visibility through a bounded `media_upload` capability, supports filename search, tag filtering, tag CRUD/assignment, bounded pagination, and per-card deletion. Private cards use one shared `media_read_namespace` capability; public cards use public delivery URLs and never receive a private capability. |
| **Media Server Limits** | Edit runtime settings (per-IP rate limits, upload size, storage quota, capability lifetimes, transform slots/queue, transcode workers/queue caps, duration/edge limits, retention). |

Background picker accepts `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `video/mp4`, `video/webm`, and `video/quicktime`. The library uploader also accepts audio (`audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/webm`, `audio/mp4`/M4A, `audio/flac`). MP4, WebM, and MOV containers may hold video or audio-only streams; the library uploader omits the `kind` hint for those files so the media service stream probe resolves the real kind. Picker backgrounds accept only image/video.

GIF and SVG are rejected before upload (browser validation and route checks) and by the media service (`415`), even when listed in `MEDIA_ALLOWED_MIME` overrides. Ingest validation, sniffing/probing, sanitization, derivative planning, and queue/storage limits remain service-owned; see the [media server docs](../../web-deploy-env/docs/media-server.md) rather than duplicating service details here.

## Reusable media picker

`src/components/media-picker.tsx` is the reusable Upload/Browse picker used by `src/components/background-uploader.tsx` for both background targets. It receives bounded server preloads (`initialBrowse`, `initialTags`, and local unavailable flags) and calls route-local Server Actions from `src/app/admin/media/actions.ts`; it never imports the server-only media client or service token.

- **Target mapping:** `home` is the public target (`home_background` reference) and allows public image/video; `admin` is the private target (`admin_background` reference) and allows private image/video. `MEDIA_PICKER_TARGET_VISIBILITY` and `MEDIA_PICKER_TARGET_KEY` in `src/lib/media-admin-types.ts` are the single parent mapping.
- **Upload tab:** validates GIF/SVG/kind in the browser, streams the file to `POST /api/admin/media/upload?target=home|admin` with `XMLHttpRequest` progress, receives the staged `assetId`, then posts JSON to `POST /api/admin/media/finalize` with `{assetId, target, tagIds}`. Tags selected in the picker apply only to the new `library:<assetId>` reference. Target writes always send `tags: []`, so repointing a background never inherits previous target tags.
- **Browse tab:** searches the app library through `browseMediaPickerAction`, scoped server-side to the target's visibility and allowed kinds (`image`/`video`), with filename query, kind toggles, single-tag filter, and bounded pagination. Tag options use the paginated searchable selector via `listMediaPickerTagsAction`. Selection calls `selectMediaPickerAction`, which re-checks admin, target visibility, allowed kinds, asset existence/liveness, and a live matching `library:<assetId>` reference before rewriting only the target reference with `tags: []`. It never clones assets or changes visibility; rejection leaves the old target untouched.
- **States and pending protection:** Upload/Browse tabs, accessible labels, loading/empty/error states, local retry states when browse or tag preloads are unavailable, and disabled controls while upload/selection is pending to prevent duplicate asset/library entries. Detail/browse tags are shown on items.

### Picker upload finalize, cleanup, and timeout behavior

The upload route (`/api/admin/media/upload`) stages only an asset and returns `{assetId}`; no references are written at that step. The finalize route owns publishing:

1. For a picker target, it verifies the immutable asset visibility matches the target and kind is image/video. It reads the mapped target reference and `library:<assetId>` reference.
2. A repeat finalize succeeds idempotently only when both references already point at this asset with the same visibility/kind and the library reference carries the requested tag set. Any other already-referenced asset is rejected (`409 asset_already_referenced`), so pre-existing assets/references are never modified.
3. It writes `library:<assetId>` with the selected tags, then writes the mapped target reference with `tags: []`. If the target write fails definitively, it preserves the old target and best-effort deletes the newly created library reference then the attempt-created unreferenced asset. If the target write times out (ambiguous), it leaves the attempt-created library reference and asset in place so client reconciliation can confirm a committed write; if not confirmed, that library entry remains for explicit library-UI deletion. Cleanup tolerates already-absent objects and only removes objects created by this attempt. If deleting the just-created library reference itself fails, the failure is reported and that orphan library entry is left for explicit library-UI deletion; retention remains the fallback for unreferenced assets. There is no retry/compensation machinery.
4. On a finalize timeout or network failure, the picker calls the bounded read-only `reconcileMediaPickerUploadAction` and reports success only when the target points at the uploaded asset and the matching library reference exists with the expected tags. Otherwise it shows an ambiguous failure and refreshes so the user can inspect before retrying. The upload route returns a friendly ambiguous timeout message if the service did not respond.

Background writes from `setBackground` and picker selection/finalize explicitly send `tags: []`. Existing background delete semantics, capability reads, and status polling are unchanged.

## Tags, search, and the Media Library page

`/admin/media/library` separates Public and Private views with server-rendered tab links and URL state (`src/app/admin/media/library/params.ts`):

- Query params: `visibility`, `q`, `tag`, `offset`. Absent/unknown visibility defaults to **Private** (preserving existing behavior). Overlong queries are dropped, malformed tag ids are preserved for an explicit unavailable-filter state, and offsets are bounded.
- Switching tabs preserves `q`/`tag` and resets `offset` to `0`. Filter submissions reset pagination. The page queries `library:` references for the active visibility only, with server-side totals and bounded pages (`MEDIA_LIBRARY_PAGE_SIZE`). Empty states distinguish “no library entries in this tab” from “no matches for active filters”; past-the-end offsets render an explicit first-page link.
- An active tag id is read via the namespace-owned `getLibraryTag`; malformed, missing, foreign-namespace, or unavailable tags render an explicit unavailable-filter state with a clear-filter link instead of an empty grid. The service normalizes tag names and queries; the parent performs only bounded input/length checks and error mapping.
- **Uploads:** each tab renders `LibraryUploader` with that tab's visibility. Capability requests, tus metadata, finalize requests, and error copy are visibility-aware. Finalize for `{target:"library", visibility}` verifies immutable asset visibility and allowed library kinds (image/video/audio), rejects mismatched or already-referenced assets, and creates `library:<assetId>` with optional tags. Public uploads use public delivery; private uploads use one namespace capability.
- **Tags:** `MediaTagEditor` provides tag create, rename, delete, search, and pagination; `MediaTagFilter` provides searchable paginated filtering; `MediaTagAssignment` is rendered on every card to assign/remove tags on that reference. Counts are labeled “namespace-wide” because they count live references carrying the tag across both tabs in the app namespace. Deletion confirms that memberships are removed while references stay. Tag CRUD/search/pagination and card assignment call `src/app/admin/media/library/actions.ts` Server Actions, which re-check `isAdmin()`, validate bounded inputs, map service errors, and revalidate `/admin/media/library`, `/admin/media`, and the asset detail route. Assignments use reference-only tag replacement so reference/asset lifecycle timestamps are untouched. A rename/delete refresh updates chips and paginated selectors from fresh server props.
- **Cards:** show filename, kind, tags, visibility context, and derivative badges. Public cards and public asset detail pages use public delivery/status scopes without capabilities; private library cards share one `media_read_namespace` capability and pending derivative polling rebuilds views with that same scope. The asset detail page shows reference tags and works for both public and private library entries (private detail uses `media_read_asset`).

Tag normalization, Unicode folding, literal substring search, filter parameter semantics, and service bounds are owned by the [media server docs](../../web-deploy-env/docs/media-server.md); exact wire shapes and error codes are owned by [API response contracts](../../web-deploy-env/docs/api-response-contracts.md).

## Library uploads and deletion

The tab uploader accepts multiple files in one selection and tracks each selected file as its own row. The library server page reads the optional parent-app environment value `MEDIA_UPLOAD_MAX_PARALLEL` (positive integer, default `3`) and passes it to the client uploader. This is a per-open-page/tab browser concurrency limit, not a `NEXT_PUBLIC_` value and not a media-server setting. Up to that many files upload concurrently; additional files wait in a FIFO queue and request their upload capability only when active. Each file shows its own `Queued`, `Preparing`, `Uploading… N%`, `Publishing…`, or error state, so one failed/invalid file does not stop the others. Finalized files leave the list and refresh the grid; failed rows stay visible with filename and error. The input remains enabled so more files can be added, and its value clears after each selection so the same file can be selected again. Leaving the page aborts active uploads best-effort and ignores in-flight callbacks. Pause/resume/cancel controls are not provided; upload state is in-memory for the open page only.

Every library card has a **Delete** button. After browser confirmation, the card's Server Action (`src/app/admin/media/library/actions.ts`) re-checks `isAdmin()`, validates the asset id, and deletes only the `library:<assetId>` reference. Deleting an already-absent reference succeeds idempotently; an ambiguous timeout is reconciled with a bounded reference read. The action never calls `deleteMedia` and never removes a referenced asset; the asset becomes unreferenced and follows the media service's `unreferenced_retention_days` policy. Successful deletion revalidates the library page and `/admin/media/asset/[id]`; failures render as a per-card error.

The browser upload queue is not a security boundary. The media service owns server-side backpressure/admission: per-IP and per-principal rate limits, active upload session/capability limits, global session/stream caps, byte-rate pacing, storage quota, and transform/transcode worker queues.

## How the app stores references

The app uses the `MEDIA_REF_NAMESPACE` namespace (default `web-starter-app`) and two reference conventions:

```
key       = home_background | admin_background | library:<assetId>
payload   = {}   // opaque; no file, kind, MIME, or tags stored in payload
tags      = [] on background targets; optional reference tag memberships on library entries
```

There is no background row in `site_config`. Replacing a background is an atomic reference `PUT`; the previous asset becomes unreferenced only when no other reference uses it. Removing a background is `DELETE` on the reference; the asset becomes unreadable immediately and its bytes follow `unreferenced_retention_days`. Reference tag memberships live in the service's normalized join table, not in the payload; tags are organization metadata on references and never keep an asset live.

Display metadata—kind, MIME, planned derivative files, dimensions, durations, sizes, and derivative statuses—comes from the server-side manifest API, not from reference payloads. The filename crosses the upload boundary as base64url (`X-Filename-B64`) so non-Latin names are stored without renaming; displayed `originalName` is unchanged for users.

The library uses the same model with `library:<assetId>`. A tus upload creates the asset; the finalize route verifies it is a same-visibility image, video, or audio asset that is not already referenced, then writes the reference (with optional tags for picker uploads). The upload capability never creates a reference, so an abandoned upload stays unreferenced and retention reclaims it. Identical bytes share one blob and its derivatives across assets; re-uploading identical bytes creates a new asset and resets `failed` derivative rows for that blob back to `pending` subject to queue admission. Visibility belongs to the asset, so a private and public upload of the same bytes coexist without changing each other; multiple references can point at one asset.

## How delivery works

The app server fetches `MediaManifest` payloads from the media management API (`getMediaManifest` for one asset, `getMediaManifests` in bounded batches for the library) and validates every field with strict TypeScript runtime guards in `src/lib/media-manifest.ts` (client-safe, shared with status polling; `src/lib/media-client.ts` is the server-only management client and re-exports the single-manifest guard and manifest types for server imports). `src/lib/media-delivery.ts` maps the plan-derived manifest into pure delivery views; server-first components (`MediaPicture`, `MediaVideo`, `MediaAudio`) render URLs built by capability-scoped callbacks or public URL builders. Manifests contain file names only—never URLs, tokens, or paths.

- **Images** render through `<picture>` with ordered AVIF/WebP `<source>` elements and a responsive JPEG `<img>` fallback, including descriptors, `sizes`, and planned dimensions. The original image is never a UI source.
- **Videos** render `<video>` with ready sources ordered AV1 WebM then H.264 MP4 and container MIME types. The original video is never a playback source. If no derivative is ready, the component renders a static poster and status instead of a broken `<video>`. Backgrounds use `autoPlay muted loop playsInline`; players use `controls`.
- **Posters** use materialized poster files only: a sibling `<picture>` overlay with AVIF → WebP → JPEG plus native JPEG `poster` baseline. The overlay hides on play/focus/pointer interaction and restores after a playback error.
- **Audio** renders `<audio controls>` with ready sources ordered Opus (`audio/ogg`) then AAC (`audio/mp4`); the original audio is never a UI source. Status text sits outside the media element.
- **Documents** remain original download links with the media service's attachment/sandbox headers.

`MediaBackground` labels its child slot with `media-background-picture` or `media-background-video`. `src/app/globals.css` styles those parent-owned placement hooks for both page and preview backgrounds; minimal descendant rules scoped under the hooks make the image, video, and poster layers fill the slot. Preview backgrounds pass the parent-owned `media-background-preview-status` status slot to `MediaVideo`; page backgrounds suppress status at the component boundary. `MediaPicture`/`MediaVideo` keep internal markup; `MediaVideo` exposes `media-video-background` and `media-video-player` variant classes.

Pending/running derivatives produce status/badge text and a bounded client leaf (`useMediaDerivativePoll`) that polls lightweight app status endpoints every 2.5 seconds for at most 35 minutes, skipping ticks while user-initiated `<video>`/`<audio>` playback is active. Decorative autoplaying background videos do not pause polling. Polling returns only validated `MediaManifest` status data (never URLs or tokens); clients rebuild delivery views using the existing capability/public URL scope from initial render, so updates keep one capability per rendered scope without re-minting grants or reloading unchanged media. It is used by the library grid, pending asset detail players, and pending `MediaBackground` pages/previews. Library cards show derivative state in the title-row badge and suppress duplicate processing/optimizing text; detail and background previews keep status text, while page backgrounds suppress all status text. `<video>`/`<audio>` remount only when the ready-source set changes. Pending home/admin backgrounds poll from the public home and admin layouts.

## Reading the backgrounds and library back

The browser receives only short-lived, operation-scoped capabilities for private media. The app server requests them from auth after its own admin check; auth signs them, media verifies them, and the app never holds a signing key.

- **Home page** (`src/app/page.tsx`): reads the `home_background` reference and fetches its manifest, then renders public `/media/public/<mediaId>/<file>` URLs through `MediaBackground`. Anonymous visitors load it directly; media requires a live reference with `visibility=public`.
- **Admin layout and media page** (`src/lib/private-backgrounds.ts`): read `admin_background` and mint one request-scoped `media_read_reference` capability for `(namespace, admin_background)` per render. A mint, manifest, or settings failure fails closed with no unsigned fallback.
- **Private library grid** (`src/lib/private-media.ts`): mints one `media_read_namespace` capability for `(namespace, library:)` per render; every image, video, audio, poster, and poster overlay file uses that one grant. The **Public** tab uses public URLs and no private capability.
- **Asset detail** (`src/app/admin/media/asset/[id]`): public entries use public URLs; private entries mint one `media_read_asset` capability for the selected asset. No `file` claim is set, so the same grant covers every derivative.

These reads happen in async Server Components; reference, manifest, and tag reads are server-side media API calls. Capabilities are never placed in cookies and never logged. Private capability lifetimes are capped by the live `private_url_ttl` setting (app requests at most 600 seconds); status polling reuses the initial URL scope and never mints replacements, so a page open beyond that lifetime needs a reload. Default media duration limits (120 s video, 600 s audio) fit within one window. Re-minting on client play errors is out of scope: browser components only call app same-origin status endpoints and never call media management/capability APIs.

## The app routes and Server Actions

| Route / module | Guard | Purpose |
|---|---|---|
| `src/app/api/admin/media/upload/route.ts` | `isAdmin()` + same-origin | Streams a picker upload to the media service with server-derived target visibility, validates admin/kind/GIF/SVG and upload limits, cleans up rejected assets, and returns `{assetId}` only. No references are written here. |
| `src/app/api/admin/media/upload-capability/route.ts` | `isAdmin()` | Mints a short-lived `media_upload` capability for the browser tus uploader with tab visibility. Byte cap and TTL are clamped to live media settings; accepts optional image/video/audio kind. |
| `src/app/api/admin/media/finalize/route.ts` | `isAdmin()` + same-origin | JSON finalize boundary for `{assetId,target:"home"|"admin",tagIds?}` picker targets and `{assetId,target:"library",visibility,tagIds?}` library tabs. Verifies immutable visibility/allowed kinds, writes library reference with tags then target reference with `tags: []`, handles idempotence, rollback/cleanup, and structured errors. |
| `src/app/api/admin/media/derivative-status/route.ts` | `isAdmin()` + same-origin | Returns validated plan-derived manifests (no URLs/tokens) for a bounded list of pending asset ids so admin surfaces can refresh derivative status without full reload or new capability. |
| `src/app/api/media/background-status/route.ts` | public | Returns the manifest for the currently published public home background video only. |
| `src/app/admin/media/page.tsx` | admin layout | Renders background previews, picker preloads (public/private browse pages and tag options with local unavailable states), picker controls, and media limits. |
| `src/app/admin/media/library/page.tsx` | admin layout | Renders Public/Private tabs, URL-state filters/pagination, tag filter/editor, visibility-aware uploader, cards, and empty/error/filter states. |
| `src/app/admin/media/asset/[id]/page.tsx` | admin layout | Shows one referenced asset from its manifest with visibility-appropriate delivery, tags, derivative status, and pending polling. |
| `src/app/admin/media/actions.ts` | `"use server"` per action | Background/settings actions plus picker browse/tag-list/select/reconcile Server Actions; each re-checks `isAdmin()`, fixes namespace server-side, bounds inputs, and returns structured results. |
| `src/app/admin/media/library/actions.ts` | `"use server"` per action | Library delete plus tag create/get/list/rename/delete and reference tag replacement Server Actions; each re-checks `isAdmin()`, bounds inputs, maps errors, and revalidates affected paths. |

`src/lib/media-client.ts` is the typed server-side client for the management API; it reads `MEDIA_SERVICE_URL`, `MEDIA_API_TOKEN`, and optional `MEDIA_REF_NAMESPACE`, and is never imported at runtime into a client component (`src/lib/media-import-boundary.test.ts` enforces this). Client leaves import only route-local Server Actions, client-safe `src/lib/media-admin-types.ts`/`media-input.ts`/`media-manifest.ts`/`media-delivery.ts`, and route-local URL helpers. Capability construction lives in `src/lib/media-capabilities.ts` and imports purpose names from `src/lib/media-contract.ts`.

## Cleanup after a rejected upload or failed picker publish

A media asset is live only while a reference exists. If the picker upload route rejects a file after ingest (wrong kind, GIF/SVG, or over-limit), it calls `deleteMedia(assetId)`, which hard-deletes an **unreferenced** asset. If finalize fails definitively after creating the library reference, the picker finalize cleanup removes only the library reference and unreferenced asset created by that attempt, preserving the old background target. If the target write times out, finalize keeps the attempt-created library entry for timeout reconciliation and explicit cleanup instead of deleting it underneath a possible committed target write. If that library-reference cleanup itself fails, the failure is reported and the orphan library entry remains for explicit library-UI deletion (retention remains the fallback for unreferenced assets); there is no background retry/compensation machinery. A library upload whose finalize rejects (for example, mislabeled document or visibility mismatch) stays unreferenced and is reclaimed by the same retention/orphan sweep.

## Per-user upload limits

`/api/admin/media/upload-capability` applies a per-admin fixed-window limit before minting a capability (`src/lib/upload-limits.ts`): `MEDIA_UPLOAD_CAPABILITIES_PER_USER` (default 10) per `MEDIA_UPLOAD_WINDOW_MS` (default 60 s). This is meaningful because the media server sees all web-app traffic from one container IP; its per-IP limits remain a backstop. Bulk library selection uses this per-admin limit; a file whose capability request returns `429` shows `Too many uploads. Try again in a minute.` while other files proceed. Exceeding the limit returns `429` with `Retry-After`. Guests are refused; minting does not create a public write path by itself — capability is single-use (bound by `jti`), scoped to `max_bytes`/`visibility`/optional `kind`, and the tus route validates it on every request.

The uploader requests `{maxBytes: file.size, visibility, kind?, ttl: 900}`, where `visibility` is the active library tab's `public` or `private`. It includes `kind: "image"` or `"audio"` only when the file type is unambiguous and omits `kind` for MP4/WebM/MOV containers so the media service probe classifies video versus audio-only. The route uses live `max_upload_mb` when `maxBytes` is omitted, clamps a supplied value to that cap, and clamps TTL to 60–3600 s and `upload_grant_max_ttl`. Supplied `maxBytes` and `ttl` must be positive integers; malformed bodies return `400`. A settings read failure fails closed instead of minting a token media may reject.

## Media Server Limits form

The page reads effective settings with a server-side call. If the media service is unreachable it renders "Media service unavailable" instead of failing the page. The form is driven by the API's setting definitions, defaults, ranges, and units, including `transform_concurrency`, `transform_queue`, video/audio transcode workers and queue caps, and video/audio duration and edge limits. Saving posts to the `saveMediaSettings` Server Action, which re-checks `isAdmin()` and forwards only numeric `setting_*` fields.

## Local development and validation

```bash
npm run dev        # starts Next.js, the media server, and the auth server together
npm run dev:app    # Next.js only
npm run media:dev  # media server only
npm run auth:dev   # auth server only
```

`scripts/dev.mjs` loads `.env` + `.env.app` + `.env.seed` for Next.js, `.env` + `.env.media` for media, and `.env` + `.env.auth` for auth (falling back to dev tokens when absent). In development, `next.config.mjs` rewrites `/media/*` to `MEDIA_SERVICE_URL`, so media URLs resolve without Caddy. Host verification for the service shape, current-shape reset, tags/search, uploads/picker, liveness, logging, backup/restore, and consumer sequencing is owned by the [media server docs](../../web-deploy-env/docs/media-server.md).

## Failure behavior

- Media service down: backgrounds and library media are omitted; picker browse/tag preloads and media limits show local unavailable messages; uploads return `502`.
- Manifest or capability mint failure: pages omit private media/URLs and log server-side without tokens; no unsigned fallback.
- Upload rejected: GIF/SVG (`415`), quota (`507 storage_quota_exceeded`), transform/transcode queue full (`503 video_transcode_queue_full`, `audio_transcode_queue_full`, or `transform_queue_full`), over-limit inputs (`422 video_too_long`, `video_too_large`, `audio_too_long`, `image_too_large`), invalid/corrupt media (`415`/`422 *_decode_failed`), or too large (`413`). Picker upload maps structured codes to actionable messages; library uploader maps known tus/finalize codes.
- Tag/search validation or conflicts: expected service codes (`invalid_tag_name`, `tag_name_conflict`, `invalid_tag_id`, `invalid_tags`, `too_many_tags`, `invalid_query`, `invalid_visibility`, `invalid_kind`, `reference_not_found`, `rate_limited`, etc.) map to stable UI messages without logging user content or raw service bodies. Unexpected failures log only safe metadata (operation, status/error name), never tag names, query strings, tokens, or raw bodies.
- Upload/finalize timeout: ambiguous writes are never blindly retried. Picker selection/finalize reconciles with bounded reads and reports success only when the intended state is confirmed; otherwise it shows an ambiguous message and refreshes. Tag rename reconciles via tag read; reference-tag replacement and library deletion reconcile via reference read/absence; background set/delete keep existing reconciliation.
- HDR video without server tone-map filters: rejected (`422 video_hdr_unsupported`) and stored nowhere.
- Pipeline unavailable: affected media class returns `503 image_pipeline_unavailable`, `video_pipeline_unavailable`, or `audio_pipeline_unavailable`; unrelated classes remain available.
- Invalid, expired, or wrong-scope capability: media returns `401 invalid_capability` or `403 capability_scope`; admin surfaces omit private media.
- Auth unavailable: private reads and upload-capability minting fail closed (`503`); public home media continues to work.
- Pending derivatives: users see processing/queued status and poster/status placeholders; pending surfaces poll derivative status until terminal status or bounded poll window end, rebuilding ready sources with existing public/capability URL scopes. Browsers lacking a modern codec fall back to the next ready `<source>` (H.264 MP4 for video, AAC M4A for audio); real codec support is browser-dependent and verified on the host browser matrix.
