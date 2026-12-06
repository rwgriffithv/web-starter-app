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

All accept images and videos; videos render `autoPlay muted loop playsInline` and the uploader only accepts `image/*` and `video/*`.

## How the app stores references

The settings form is a plain file input handled by `BackgroundUploader`, which POSTs the file to `/api/admin/media/upload?target=home|admin`. The route uploads to the media service and then stores only a reference in `site_config`:

```
home_background  = {"hash":"<sha256>","file":"lg.webp","kind":"image","mime":"image/png"}
admin_background = {"hash":"<sha256>","file":"original.mp4","kind":"video","mime":"video/mp4"}
```

`src/lib/backgrounds.ts` parses and validates these values (hash format, known kinds) before use; malformed JSON is treated as "no background". Image backgrounds use the largest configured media variant at or below the display width (falling back to the original), and video backgrounds use the original.

## Reading the backgrounds back

- **Home page** (`src/app/page.tsx`): reads `home_background` and renders `/media/public/<hash>/<file>`. Anonymous visitors load it directly; the media service checks the row is public.
- **Admin layout** (`src/app/admin/layout.tsx`): runs behind the `isAdmin()` guard, reads `admin_background`, and asks the media API to sign the private URL on each render. The signed URL is short-lived (default 10 minutes) and only ever reaches an authenticated admin.

## The app routes

| Route | Guard | Purpose |
|---|---|---|
| `src/app/api/admin/media/upload/route.ts` | `isAdmin()` | Streams the uploaded file to the media service (public for home, private for admin) and updates `site_config`. |
| `src/app/api/media/upload-grant/route.ts` | `getCurrentUser()` | Mints a short-lived tus upload grant for authenticated users. |

`src/lib/media-client.ts` is the typed server-side client for the media API; it reads `MEDIA_SERVICE_URL` and `MEDIA_API_TOKEN` and is never imported into a client component.

## Per-user upload limits

`/api/media/upload-grant` applies a per-user fixed-window limit before minting a grant (`src/lib/upload-limits.ts`): `MEDIA_UPLOAD_GRANTS_PER_USER` (default 10) per `MEDIA_UPLOAD_WINDOW_MS` (default 60 s). This is the meaningful control because the media server sees all web-app traffic from a single container IP; its per-IP limits remain a backstop. Exceeding the limit returns `429` with `Retry-After`.

## Media Server Limits form

The page reads the effective settings with a server-side call. If the media service is unreachable it renders "Media service unavailable" instead of failing the page. Saving posts to the `saveMediaSettings` server action, which re-checks `isAdmin()` and forwards only the numeric `setting_*` fields.

## Local development

```bash
npm run dev        # starts Next.js, the media server, and the auth server together
npm run dev:app    # Next.js only
npm run media:dev  # media server only
npm run auth:dev   # auth server only
```

`scripts/dev.mjs` loads `.env` + `.env.app` for Next.js, `.env` + `.env.media` for the media server, and `.env` + `.env.auth` for the auth server (falling back to dev tokens when they are absent). In development, `next.config.mjs` rewrites `/media/*` to `MEDIA_SERVICE_URL`, so media URLs resolve without Caddy.

## Failure behavior

- Media service down: backgrounds are omitted; the limits section shows an unavailable message; uploads return `502`.
- Upload rejected (unsupported type, quota, too large): the route forwards the media server's error and the uploader displays it.
- Invalid or tampered signed URL: the media server returns `401` and the admin page simply has no background.
