# Media in the Admin Panel

- **Date:** 2026-12-18
- **Scope:** How `web-starter-app` uses the shared media service (`web-deploy-env/media-server`) for image, video, and audio delivery.
- **Reference:** [web-deploy-env/docs/media-server.md](../../web-deploy-env/docs/media-server.md) documents the media server's authentication model, API, schema, manifest contract, and integration patterns. This page only covers the app-specific wiring.

## Fresh data requirement

This revision replaces the old `variants`/single-file media model with a
manifest-driven image/video/audio derivative pipeline. At startup the media
service validates the exact current user-table set (with no schema-version
tracking) and refuses old or unknown media databases with no migration or
compatibility mode. Start with a fresh media data directory (or restore a
backup created in the new shape) before deploying the app and media service
together.

## What the admin can do

Admin → Media (`/admin/media`) exposes the media controls:

| Control | Behavior |
|---|---|
| **Home Page Background** | Upload an image or muted video shown behind the public home page. Stored with `visibility=public`. |
| **Admin Background** | Upload an image or muted video shown behind every admin page. Stored with `visibility=private`; reads use `media_read_reference`. |
| **Private Library** | Upload multiple images, videos, or audio with tus (`media_upload`) through a bounded configurable parallel queue, publish each as a `library:<assetId>` reference, browse the grid with one `media_read_namespace` capability, and delete individual library references from each card. Opening an item uses `media_read_asset`. |
| **Media Server Limits** | Edit the media server's runtime settings (per-IP rate limits, upload size, storage quota, capability lifetimes, transform slots/queue, video/audio transcode workers and queue caps, duration/edge limits, retention). |

Background uploads accept `image/jpeg`, `image/png`, `image/webp`,
`image/avif`, `video/mp4`, `video/webm`, and `video/quicktime`. The library
also accepts audio (`audio/mpeg`, `audio/ogg`, `audio/wav`, `audio/webm`,
`audio/mp4`/M4A, `audio/flac`). MP4, WebM, and MOV containers may hold video or
audio-only streams; the library uploader omits the `kind` hint for those files
so the media service stream probe resolves the real kind. Audio-only QuickTime
(`.mov`) is rejected.

GIF and SVG are rejected before upload and by the media service (`415`), even
when listed in `MEDIA_ALLOWED_MIME` overrides. The media server sniffs and probes
untrusted input before storing it and rejects unsupported, corrupt, or
over-limit files. Images are sanitized and receive responsive width variants in
AVIF → WebP → JPEG. Videos get poster stills in AVIF/WebP/JPEG synchronously at
ingest plus bounded asynchronous AV1/Opus WebM and H.264/AAC MP4 derivatives.
Audio gets bounded asynchronous Ogg Opus and AAC-LC M4A derivatives. The upload
response returns after ingest validation and poster creation, not after slow
video/audio transcodes finish.

## Library uploads and deletion

The Private Library file input accepts multiple files in one selection and
tracks every selected file as its own row. The library server page reads the
optional parent-app environment value `MEDIA_UPLOAD_MAX_PARALLEL` (positive
integer, default `3`) and passes it to the client uploader. This is a
per-open-page/tab browser concurrency limit, not a `NEXT_PUBLIC_` value and not
a media-server setting. Up to that many files upload concurrently; additional
files wait in an unbounded FIFO queue and request their upload capability only
when they become active. Each file shows its own `Queued`, `Preparing`,
`Uploading… N%`, `Publishing…`, or error state, so one failed or invalid file
does not stop or overwrite the others. Finalized files leave the list and
refresh the library grid; failed rows stay visible with their file name and
error. The file input stays enabled while uploads run so more files can be
added, and its value is cleared after each selection so the same file can be
selected again. Leaving the page aborts active uploads best-effort and ignores
in-flight callbacks. Pause/resume/cancel controls are not provided, and
resume-after-leaving is deferred to a later design; upload state is in-memory
for the open page only.

Every library card has a **Delete** button. After browser confirmation, the
card's Server Action (`src/app/admin/media/library/actions.ts`) re-checks
`isAdmin()`, validates the asset id, and deletes only the
`library:<assetId>` reference. Deleting an already-absent reference succeeds
idempotently, and an ambiguous timeout is reconciled with a bounded reference
read. The action never calls `deleteMedia` and never removes a referenced
asset; the asset becomes unreferenced and its bytes follow the media service's
`unreferenced_retention_days` policy. Successful deletion revalidates the
library page and the `/admin/media/asset/[id]` route pattern; failures render
as a per-card error.

The browser upload queue is not a security boundary. The media server remains
the owner of server-side backpressure and admission controls: per-IP and
per-principal rate limits, active upload session/capability limits, global
session/stream caps, byte-rate pacing, storage quota, and transform/transcode
worker queues.

## How the app stores references

The background upload route (`/api/admin/media/upload?target=home|admin`)
streams the file to the media service, then creates a **media reference** at
`/media/api/v1/refs/<namespace>/<key>`.

```
namespace = MEDIA_REF_NAMESPACE (default "web-starter-app")
key       = home_background | admin_background
payload   = {}   // opaque; no file, kind, or MIME selection is stored
```

The reference's `assetId` is the media asset id. There is no background row in
`site_config`, and the app never calls a media delete when replacing a
background: `PUT` moves the reference atomically, and the media service
unreferences the previous asset only when no other reference uses it. Removing
a background is `DELETE` on the reference; the asset becomes unreadable
immediately and its bytes are retained for `unreferenced_retention_days`.

The media service treats the payload as opaque JSON. Display metadata—kind,
MIME, planned derivative files, dimensions, durations, sizes, and derivative
statuses—comes from the server-side manifest API, not from reference payloads.
The filename crosses the app/media boundary as base64url (`X-Filename-B64`)
rather than raw UTF-8, so CJK, emoji, and other non-Latin names are stored
without renaming.

The library uses the same model with a different key convention: `library:<assetId>`
and payload `{}`. A browser tus upload creates the asset; the admin finalize
route verifies it is a private image, video, or audio asset that is not already
referenced, then writes the reference. The upload capability never creates a
reference itself, so an abandoned upload stays unreferenced and retention
reclaims it. Identical bytes share one blob and its derivatives across assets;
re-uploading identical bytes creates a new asset and resets `failed` derivative
rows for that blob back to `pending` subject to queue admission.

The media service stores identical bytes once (a content-addressed **blob**)
but records a separate **asset** per upload. Visibility belongs to the asset, so
a private upload and a public upload of the same bytes coexist without changing
each other. Multiple references can point at one asset; the service reclaims the
blob only when no asset uses it and no reference uses the asset, after retention.

## How delivery works

The app server fetches `MediaManifest` payloads from the media management API
(`getMediaManifest` for one asset, `getMediaManifests` in bounded batches for
the library) and validates every field with strict TypeScript runtime guards in
`src/lib/media-manifest.ts` (client-safe, shared with status polling;
`src/lib/media-client.ts` is the server-only management client and re-exports
the single-manifest guard and manifest types for server imports).
`src/lib/media-delivery.ts` maps the
plan-derived manifest into pure delivery views; the server-first components
(`MediaPicture`, `MediaVideo`, `MediaAudio`) render URLs built by
capability-scoped callbacks. Manifests contain file names only—never URLs,
tokens, or paths.

- **Images** render through `<picture>` with ordered AVIF and WebP `<source>`
  elements and a responsive JPEG `<img>` fallback, including width descriptors,
  `sizes`, and planned dimensions. The original image is never a UI source.
- **Videos** render `<video>` with ready sources ordered AV1 WebM then H.264
  MP4 and container MIME `type` values (`video/webm`, `video/mp4`; no codec
  parameters). The original video is never a playback source. If no derivative
  is ready, the component renders a static poster and status instead of a
  broken `<video>`. Backgrounds use `autoPlay muted loop playsInline`;
  players use `controls`.
- **Posters** use materialized poster files only: a sibling `<picture>` overlay
  with AVIF → WebP → JPEG order plus a native JPEG `poster` baseline on the
  `<video>` for no-JavaScript and pre-hydration rendering. The overlay is
  hidden on play/focus/pointer interaction and restored after a playback error.
- **Audio** renders `<audio controls>` with ready sources ordered Opus
  (`audio/ogg`) then AAC (`audio/mp4`) and the original audio is never a UI
  source. Status text sits outside the media element, including playback
  failures.
- **Documents** remain original download links with the media service's
  attachment/sandbox headers.

`MediaBackground` labels its child slot with `media-background-picture` or
`media-background-video`. `src/app/globals.css` styles those parent-owned
placement hooks for both page and preview backgrounds instead of matching
ancestor/element structure; minimal descendant rules scoped under the hooks make
the image, video, and poster layers fill the slot. Preview backgrounds also pass
the parent-owned `media-background-preview-status` status slot to `MediaVideo`;
page backgrounds suppress status at the component boundary. `MediaPicture` and
`MediaVideo` keep their own internal markup; `MediaVideo` also exposes the
`media-video-background` and `media-video-player` variant classes.

Pending or running derivatives produce status/badge text and a bounded client
leaf (`useMediaDerivativePoll`) that polls lightweight app status endpoints
every 2.5 seconds for at most 35 minutes, skipping ticks while user-initiated
`<video>`/`<audio>` playback is active. Decorative autoplaying background
videos do not pause polling, so their ready-source set can still adopt the
completed plan. Polling returns only validated `MediaManifest` status data
(never URLs or tokens); clients rebuild delivery views with the existing
capability URL scope from the initial render, so updates keep one capability
per rendered media scope without re-minting grants or reloading unchanged
media. It is used by the library grid, pending video/audio asset detail
players, and pending `MediaBackground` pages/previews. Library cards show
derivative state in the title-row badge and suppress duplicate
processing/optimizing status text (playback errors still surface); detail and
background previews keep their status text, while page backgrounds suppress all
status text. `<video>`/`<audio>` remount only
when the ready-source set changes. Pending home and admin backgrounds poll from
the public home and admin layouts as well.

## Reading the backgrounds back

The browser receives only short-lived, operation-scoped capabilities. The app
server requests them from auth after its own admin check; auth signs them, media
verifies them, and the app never holds a signing key.

- **Home page** (`src/app/page.tsx`): reads the `home_background` reference and
  fetches its manifest, then renders public `/media/public/<mediaId>/<file>`
  URLs through `MediaBackground`. Anonymous visitors load it directly; the media
  service resolves the asset and requires a live reference with
  `visibility=public`.
- **Admin layout and media page** (`src/lib/private-backgrounds.ts`): read the
  `admin_background` reference and mint one request-scoped
  `media_read_reference` capability for `(namespace, admin_background)` per
  render. Every image/video/poster file uses that one grant. A mint, manifest,
  or settings failure fails closed with no unsigned fallback.
- **Library grid** (`src/lib/private-media.ts`): lists `library:` references
  through the management API and mints one `media_read_namespace` capability for
  `(namespace, library:)`. Every image, video, audio, poster, and poster-overlay
  file in the grid uses that one grant.
- **Asset detail** (`src/app/admin/media/asset/[id]`): mints one
  `media_read_asset` capability for the selected asset. No `file` claim is set,
  so the same grant covers every image, video, audio, and poster derivative.

These reads happen in async Server Components; the reference lookup and
manifest calls are server-side media API calls. Capabilities are never placed in
cookies and never logged. Private capability lifetimes are capped by the live
`private_url_ttl` setting (the app requests at most 600 seconds); status polling
reuses the initial capability URL scope and never mints a replacement, so a page
left open beyond that lifetime needs a reload to mint fresh URLs. The default
media duration limits (120 s video, 600 s audio) fit within one window.
Re-minting on client play errors is intentionally out of scope: browser
components only call the app's same-origin status endpoints and never call the
media management or capability APIs.

## The app routes

| Route | Guard | Purpose |
|---|---|---|
| `src/app/api/admin/media/upload/route.ts` | `isAdmin()` | Streams the uploaded file to the media service on the trusted management plane (public for home, private for admin), rejects GIF/SVG, maps ingest/queue/pipeline errors (including `507`), and writes the opaque background reference. |
| `src/app/api/admin/media/upload-capability/route.ts` | `isAdmin()` | Mints a short-lived `media_upload` capability for the browser tus uploader. Byte cap and TTL are clamped to the live media settings; accepts optional image/video/audio kind. |
| `src/app/api/admin/media/finalize/route.ts` | `isAdmin()` | Verifies an uploaded asset is a private image, video, or audio asset and publishes it as `library:<assetId>` with payload `{}`. Upload and publication stay separate. |
| `src/app/api/admin/media/derivative-status/route.ts` | `isAdmin()` + same-origin | Returns validated plan-derived manifests (no URLs or tokens) for a bounded list of pending asset ids so admin surfaces can refresh derivative status without a full-page refresh or a new capability. |
| `src/app/api/media/background-status/route.ts` | public | Returns the manifest for the currently published public home background video only, used by public pending-video polling. |
| `src/app/admin/media/library/page.tsx` | admin layout | Lists `library:` references, batch-fetches manifests, mints one namespace capability, and renders the responsive grid with status-only polling for pending cards. |
| `src/app/admin/media/asset/[id]/page.tsx` | admin layout | Shows one referenced asset from its manifest with an asset-scoped capability, derivative status metadata, and status-only polling for pending video/audio. |

`src/lib/media-client.ts` is the typed server-side client for the management
API; it reads `MEDIA_SERVICE_URL`, `MEDIA_API_TOKEN`, and the optional
`MEDIA_REF_NAMESPACE`, and is never imported into a client component.
Capability construction lives in `src/lib/media-capabilities.ts` and imports
purpose names from `src/lib/media-contract.ts`.

## Cleanup after a rejected upload

A media asset is live only while a reference exists. If the background upload
route rejects a file after ingest (wrong kind, GIF, or a reference write
failure), it calls `deleteMedia(assetId)`, which hard-deletes an
**unreferenced** asset. If that cleanup also fails, the asset is unreferenced
and the media service's `orphan_grace_hours` sweep reclaims it; no dangling
active media is left behind. A library upload whose finalize step rejects (for
example, a mislabeled document) stays unreferenced and is reclaimed by the same
sweep.

## Per-user upload limits

`/api/admin/media/upload-capability` applies a per-admin fixed-window limit
before minting a capability (`src/lib/upload-limits.ts`):
`MEDIA_UPLOAD_CAPABILITIES_PER_USER` (default 10) per `MEDIA_UPLOAD_WINDOW_MS`
(default 60 s). This is the meaningful control because the media server sees all
web-app traffic from a single container IP; its per-IP limits remain a backstop.
Bulk library selection still uses this per-admin limit; a file whose capability
request returns `429` shows `Too many uploads. Try again in a minute.` while
other files proceed. Exceeding the limit returns `429` with `Retry-After`.
Guests are refused; minting
does not create a public write path on its own — the capability is single-use
(bound by `jti`), scoped to `max_bytes`/`visibility`/optional `kind`, and the
tus route validates it on every request.

The uploader requests
`{maxBytes: file.size, visibility: "private", kind?, ttl: 900}`. It includes
`kind: "image"` or `"audio"` only when the file type is unambiguous and omits
`kind` for MP4/WebM/MOV containers so the media service probe classifies video
versus audio-only. The route uses the live `max_upload_mb` when `maxBytes` is
omitted, clamps a supplied value to that cap, and clamps TTL to 60–3600 s and
`upload_grant_max_ttl`. Supplied `maxBytes` and `ttl` values must be positive
integers; malformed bodies return `400`. A settings read failure fails closed
instead of minting a token media may reject.

## Media Server Limits form

The page reads the effective settings with a server-side call. If the media
service is unreachable it renders "Media service unavailable" instead of
failing the page. The form is driven by the API's setting definitions,
defaults, ranges, and units, including `transform_concurrency`,
`transform_queue`, video/audio transcode workers and queue caps, and
video/audio duration and edge limits. Saving posts to the `saveMediaSettings`
server action, which re-checks `isAdmin()` and forwards only the numeric
`setting_*` fields.

## Local development

```bash
npm run dev        # starts Next.js, the media server, and the auth server together
npm run dev:app    # Next.js only
npm run media:dev  # media server only
npm run auth:dev   # auth server only
```

`scripts/dev.mjs` loads `.env` + `.env.app` + `.env.seed` for Next.js,
`.env` + `.env.media` for the media server, and `.env` + `.env.auth` for the auth
server (falling back to dev tokens when they are absent). In development,
`next.config.mjs` rewrites `/media/*` to `MEDIA_SERVICE_URL`, so media URLs
resolve without Caddy.

## Failure behavior

- Media service down: backgrounds and library media are omitted; the limits
  section shows an unavailable message; uploads return `502`.
- Manifest or capability mint failure: pages omit private media/URLs and log
  server-side without tokens; there is no unsigned fallback.
- Upload rejected: GIF/SVG (`415`), quota (`507 storage_quota_exceeded`),
  transform/transcode queue full (`503 video_transcode_queue_full`,
  `audio_transcode_queue_full`, or `transform_queue_full`), over-limit inputs (`422 video_too_long`,
  `video_too_large`, `audio_too_long`, `image_too_large`), invalid/corrupt
  media (`415`/`422 *_decode_failed`), or too large (`413`). The background route
  forwards status codes and structured messages; the library uploader maps known
  error codes from tus/finalize responses to actionable messages.
- HDR video without server tone-map filters: rejected
  (`422 video_hdr_unsupported`) and stored nowhere.
- Pipeline unavailable (missing ffmpeg/libvips capabilities on the server):
  affected media class returns `503 image_pipeline_unavailable`,
  `video_pipeline_unavailable`, or `audio_pipeline_unavailable`; unrelated
  classes remain available.
- Invalid, expired, or wrong-scope capability: the media server returns `401
  invalid_capability` or `403 capability_scope`; the admin page simply has no
  private media.
- Auth unavailable: private reads and upload-capability minting fail closed
  (`503`); public home media continues to work.
- Pending derivatives: users see processing/queued status and poster/status
  placeholders; pending surfaces poll derivative status automatically until
  terminal status or the bounded poll window ends, rebuilding ready sources
  with the existing capability URLs. A browser that lacks a modern codec falls
  back to the next ready `<source>` (H.264 MP4 for video, AAC M4A for audio);
  real codec support is browser-dependent and verified on the host browser
  matrix.
