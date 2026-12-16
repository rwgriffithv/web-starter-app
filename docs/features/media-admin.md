# Media in the Admin Panel

- **Date:** 2026-12-11
- **Scope:** How `web-starter-app` uses the shared media service (`web-deploy-env/media-server`) from its admin panel.
- **Reference:** [web-deploy-env/docs/media-server.md](../../web-deploy-env/docs/media-server.md) documents the media server's authentication model, API, and integration patterns. This page only covers the app-specific wiring.

## What the admin can do

Admin → Media (`/admin/media`) exposes four media controls:

| Control | Behavior |
|---|---|
| **Home Page Background** | Upload an image or muted video shown behind the public home page. Stored with `visibility=public`. |
| **Admin Background** | Upload an image or muted video shown behind every admin page. Stored with `visibility=private`; reads use `media_read_reference`. |
| **Private Library** | Upload images/videos with tus (`media_upload`), publish each as a `library:<assetId>` reference, and browse the grid with one `media_read_namespace` capability. Opening an item uses `media_read_asset`. |
| **Media Server Limits** | Edit the media server's runtime settings (per-IP rate limits, upload size, storage quota, capability lifetimes, transform concurrency/queue, retention). |

Uploads accept `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `video/mp4`, and `video/webm`. GIF is deliberately rejected: it is a legacy format with a large compatibility and processing burden and no advantage over modern image/video formats. Tell users to re-encode animated content as MP4/WebM and static images as PNG/WebP/AVIF. Videos render `autoPlay muted loop playsInline`; the media server sniffs the real type before anything is stored. Every accepted video also gets a `poster.webp` still frame at ingest, which the app passes to `<video poster>` so the area is not blank while the video loads or if autoplay is deferred.

## How the app stores references

The settings form is a plain file input handled by `BackgroundUploader`, which POSTs the file to `/api/admin/media/upload?target=home|admin`. The route uploads to the media service, then creates a **media reference** at `/media/api/v1/refs/<namespace>/<key>`. The reference payload carries the display metadata this app needs:

```
namespace = MEDIA_REF_NAMESPACE (default "web-starter-app")
key       = home_background | admin_background
payload   = {"file":"lg.webp","kind":"image","mime":"image/png"}   // or a video original
```

The reference's `assetId` is the media asset id. There is no background row in `site_config`, and the app never calls a media delete when replacing a background: `PUT` moves the reference atomically, and the media service unreferences the previous asset only when no other reference uses it. Removing a background is `DELETE` on the reference; the asset becomes unreadable immediately and its bytes are retained for `unreferenced_retention_days`.

The media service treats the payload as opaque JSON. Backgrounds are entirely an app-level concept: the service has no background endpoint, table, or field, and another app could store `{alt, crop}` or no payload at all. The filename crosses the app/media boundary as base64url (`X-Filename-B64`) rather than raw UTF-8, so CJK, emoji, and other non-Latin names are stored without renaming.

The demo library uses the same model with a different convention: the reference key is `library:<assetId>` and the payload is `{file, kind, mime}`. A browser tus upload creates the asset; the admin finalize route verifies it is private image/video, unreferenced, and then writes the reference. The upload capability never creates a reference itself, so an abandoned upload stays unreferenced and retention reclaims it.

`src/lib/backgrounds.ts` validates the payload (`file`, `kind`, `mime`) and the asset-id shape before use; a missing reference, unavailable service, or malformed payload is treated as "no background". At upload time, image backgrounds store the largest configured media variant at or below 1920 px. If every configured variant is wider than 1920 px, the smallest configured variant is stored; the original is used only when no variants are configured. Video backgrounds always use the original for playback; their poster is resolved deterministically from `kind` (`poster.webp`), so the reference payload does not need another field. `src/components/media-background.tsx` passes the resolved URL to `<video poster>`. For private videos the same reference-scoped capability covers both the video and poster; if the capability mint fails, both URLs are omitted. Videos ingested before poster support lack a poster file and play without one until the same bytes are re-uploaded.

The media service stores identical bytes once (a content-addressed **blob**) but records a separate **asset** per upload. Visibility belongs to the asset, so a private upload and a public upload of the same bytes coexist without changing each other. Multiple references can point at one asset; the service reclaims the blob only when no asset uses it and no reference uses the asset, after retention.

## Reading the backgrounds back

The browser receives only short-lived, operation-scoped capabilities. The app server requests them from auth after its own admin check; auth signs them, media verifies them, and the app never holds a signing key.

- **Home page** (`src/app/page.tsx`): reads the `home_background` reference and renders `/media/public/<mediaId>/<file>`. For videos it also passes `/media/public/<mediaId>/poster.webp`. Anonymous visitors load it directly; the media service resolves the asset and requires a live reference with `visibility=public`.
- **Admin layout and media page** (`src/lib/private-backgrounds.ts`): read the `admin_background` reference. Each request mints one `media_read_reference` capability for `(namespace, admin_background)` and builds both the primary and poster URLs with it. The layout and page share the request-scoped mint. A mint, settings, or URL failure removes both URLs; there is no unsigned fallback.
- **Library grid** (`src/lib/private-media.ts`): lists `library:` references through the management API and mints one `media_read_namespace` capability for `(namespace, library:)`. Every image/video and poster in the grid uses that one grant.
- **Asset detail** (`src/app/admin/media/asset/[id]`): mints one `media_read_asset` capability for the selected asset. No `file` claim is set, so the same grant also covers a video poster.

These reads happen in async Server Components; the reference lookup is a server-side media API call. Capabilities are never placed in cookies and never logged.

## The app routes

| Route | Guard | Purpose |
|---|---|---|
| `src/app/api/admin/media/upload/route.ts` | `isAdmin()` | Streams the uploaded file to the media service on the trusted management plane (public for home, private for admin) and writes the background reference. |
| `src/app/api/admin/media/upload-capability/route.ts` | `isAdmin()` | Mints a short-lived `media_upload` capability for the browser tus uploader. Byte cap and TTL are clamped to the live media settings. |
| `src/app/api/admin/media/finalize/route.ts` | `isAdmin()` | Verifies an uploaded asset and publishes it as `library:<assetId>` through the management API. Upload and publication stay separate. |
| `src/app/admin/media/library/page.tsx` | admin layout | Lists `library:` references, mints one namespace capability, renders the grid. |
| `src/app/admin/media/asset/[id]/page.tsx` | admin layout | Shows one referenced asset with an asset-scoped capability. |

`src/lib/media-client.ts` is the typed server-side client for the management API; it reads `MEDIA_SERVICE_URL`, `MEDIA_API_TOKEN`, and the optional `MEDIA_REF_NAMESPACE`, and is never imported into a client component. Capability construction lives in `src/lib/media-capabilities.ts` and imports purpose names from `src/lib/media-contract.ts`.

## Cleanup after a rejected upload

A media asset is live only while a reference exists. If the upload route rejects a file after ingest (wrong kind, GIF) or the reference write fails, it calls `deleteMedia(assetId)`, which hard-deletes an **unreferenced** asset. If that cleanup also fails, the asset is unreferenced and the media service's `orphan_grace_hours` sweep reclaims it; no dangling active media is left behind.

## Per-user upload limits

`/api/admin/media/upload-capability` applies a per-admin fixed-window limit before minting a capability (`src/lib/upload-limits.ts`): `MEDIA_UPLOAD_CAPABILITIES_PER_USER` (default 10) per `MEDIA_UPLOAD_WINDOW_MS` (default 60 s). This is the meaningful control because the media server sees all web-app traffic from a single container IP; its per-IP limits remain a backstop. Exceeding the limit returns `429` with `Retry-After`. Guests are refused; minting does not create a public write path on its own — the capability is single-use (bound by `jti`), scoped to `max_bytes`/`visibility`/optional `kind`, and the tus route validates it on every request.

The uploader requests `{maxBytes: file.size, visibility: "private", kind, ttl: 900}`. The route uses the live `max_upload_mb` when `maxBytes` is omitted, clamps a supplied value to that cap, and clamps TTL to 60–3600 s and `upload_grant_max_ttl`. A settings read failure fails closed instead of minting a token media may reject.

## Media Server Limits form

The page reads the effective settings with a server-side call. If the media service is unreachable it renders "Media service unavailable" instead of failing the page. Saving posts to the `saveMediaSettings` server action, which re-checks `isAdmin()` and forwards only the numeric `setting_*` fields.

## Local development

```bash
npm run dev        # starts Next.js, the media server, and the auth server together
npm run dev:app    # Next.js only
npm run media:dev  # media server only
npm run auth:dev   # auth server only
```

`scripts/dev.mjs` loads `.env` + `.env.app` + `.env.seed` for Next.js, `.env` + `.env.media` for the media server, and `.env` + `.env.auth` for the auth server (falling back to dev tokens when they are absent). In development, `next.config.mjs` rewrites `/media/*` to `MEDIA_SERVICE_URL`, so media URLs resolve without Caddy.

## Failure behavior

- Media service down: backgrounds and library media are omitted; the limits section shows an unavailable message; uploads return `502`.
- Capability mint/settings failure: the page/grid renders without private URLs, the uploader shows a generic error, and both failures are logged server-side without the token.
- Upload rejected (unsupported type (including GIF), quota, too large): the route forwards the media server's error and the uploader displays it.
- Video cannot be decoded: the media server rejects the upload (`422 video_decode_failed`) and stores nothing; the uploader asks the user to check the file.
- Video pipeline unavailable (ffmpeg missing on the server): the media server returns `503 video_pipeline_unavailable`; the app surfaces it as a temporary processing outage (`502` to the browser).
- Invalid, expired, or wrong-scope capability: the media server returns `401 invalid_capability` or `403 capability_scope`; the admin page simply has no private media.
- Auth unavailable: private reads and upload-capability minting fail closed (`503`); public home media continues to work.
