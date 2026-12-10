# Media in the Admin Panel

- **Date:** 2026-12-05
- **Scope:** How `web-starter-app` uses the shared media service (`web-deploy-env/media-server`) from its admin panel.
- **Reference:** [web-deploy-env/docs/media-server.md](../../web-deploy-env/docs/media-server.md) documents the media server's authentication model, API, and integration patterns. This page only covers the app-specific wiring.

## What the admin can do

Admin → Media (`/admin/media`) exposes three media controls:

| Control | Behavior |
|---|---|
| **Home Page Background** | Upload an image or muted video shown behind the public home page. Stored with `visibility=public`. |
| **Admin Background** | Upload an image or muted video shown behind every admin page. Stored with `visibility=private`. |
| **Media Server Limits** | Edit the media server's runtime settings (per-IP rate limits, upload size, storage quota, signed URL TTL, transform concurrency/queue, retention). |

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

`src/lib/backgrounds.ts` validates the payload (`file`, `kind`, `mime`) and the asset-id shape before use; a missing reference, unavailable service, or malformed payload is treated as "no background". At upload time, image backgrounds store the largest configured media variant at or below 1920 px. If every configured variant is wider than 1920 px, the smallest configured variant is stored; the original is used only when no variants are configured. Video backgrounds always use the original for playback; their poster is resolved deterministically from `kind` (`poster.webp`), so the reference payload does not need another field.

The media service stores identical bytes once (a content-addressed **blob**) but records a separate **asset** per upload. Visibility belongs to the asset, so a private upload and a public upload of the same bytes coexist without changing each other. Multiple references can point at one asset; the service reclaims the blob only when no asset uses it and no reference uses the asset, after retention.

## Reading the backgrounds back

- **Home page** (`src/app/page.tsx`): reads the `home_background` reference and renders `/media/public/<mediaId>/<file>`. For videos it also passes `/media/public/<mediaId>/poster.webp`. Anonymous visitors load it directly; the media service resolves the asset and requires a live reference with `visibility=public`.
- **Admin layout** (`src/app/admin/layout.tsx`): runs behind the `isAdmin()` guard, reads the `admin_background` reference, and asks the media API to sign the private URL on each render. For videos it signs `poster.webp` in parallel; a poster signing failure only omits the poster and never stops the video. The signed URLs are short-lived (default 10 minutes) and only ever reach an authenticated admin.

Both reads happen in async Server Components; the reference lookup is a server-side media API call.

## The app routes

| Route | Guard | Purpose |
|---|---|---|
| `src/app/api/admin/media/upload/route.ts` | `isAdmin()` | Streams the uploaded file to the media service (public for home, private for admin) and writes the background reference. |
| `src/app/api/media/upload-grant/route.ts` | `isAdmin()` | Mints a short-lived tus upload grant for admins (the media server has no role concept; the app is the authentication boundary). |

`src/lib/media-client.ts` is the typed server-side client for the media API; it reads `MEDIA_SERVICE_URL`, `MEDIA_API_TOKEN`, and the optional `MEDIA_REF_NAMESPACE`, and is never imported into a client component.

## Cleanup after a rejected upload

A media asset is live only while a reference exists. If the upload route rejects a file after ingest (wrong kind, GIF) or the reference write fails, it calls `deleteMedia(assetId)`, which hard-deletes an **unreferenced** asset. If that cleanup also fails, the asset is unreferenced and the media service's `orphan_grace_hours` sweep reclaims it; no dangling active media is left behind.

## Per-user upload limits

`/api/media/upload-grant` applies a per-admin fixed-window limit before minting a grant (`src/lib/upload-limits.ts`): `MEDIA_UPLOAD_GRANTS_PER_USER` (default 10) per `MEDIA_UPLOAD_WINDOW_MS` (default 60 s). This is the meaningful control because the media server sees all web-app traffic from a single container IP; its per-IP limits remain a backstop. Exceeding the limit returns `429` with `Retry-After`. Guests are refused; minting does not create a public write path on its own — the grant is single-use and the tus route still validates it.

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

- Media service down: backgrounds are omitted; the limits section shows an unavailable message; uploads return `502`.
- Upload rejected (unsupported type (including GIF), quota, too large): the route forwards the media server's error and the uploader displays it.
- Video cannot be decoded: the media server rejects the upload (`422 video_decode_failed`) and stores nothing; the uploader asks the user to check the file.
- Video pipeline unavailable (ffmpeg missing on the server): the media server returns `503 video_pipeline_unavailable`; the app surfaces it as a temporary processing outage (`502` to the browser).
- Invalid or tampered signed URL: the media server returns `401` and the admin page simply has no background.
