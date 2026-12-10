# Media Server

- **Date:** 2026-12-05
- **Scope:** Shared media file server in `web-deploy-env/media-server/`, deployed as the `media` container alongside `app`, `auth`, `caddy`, and `tunnel`.

## Context

Every site deployed with this framework serves media: at minimum a logo and landing image, commonly user uploads. Before this change the parent app had no media handling and the deployment toolkit only reserved a media directory. The goal was one small, common service that stores media, serves it efficiently, generates image derivatives, and exposes a clean HTTP API for any web app in the framework.

## Design Decisions

The media service lives in `web-deploy-env` rather than a third submodule because it is coupled to deployment assets (compose mounts, Caddyfile routes, backup script, base image) and because one bootstrap/update cycle per project is enough. Its internal architecture is documented in [`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md).

The app-level decision is that `web-starter-app` consumes the service over HTTP only:

- `src/lib/media-client.ts` is server-only and is the single boundary to the media API.
- Home-page media is uploaded as `public` and served from the public namespace.
- Admin media is uploaded as `private`; the admin layout signs a short-lived URL per request, so only an authenticated admin ever receives one.
- The app stores a **media reference** (`namespace`, key, `assetId`, opaque payload) through the media API; it never stores an asset id in `site_config` and never deletes assets as part of a replacement. The media service owns reference lifecycle and reclaims unreferenced assets after retention.

## Reference Registry and GC

The media service separates references, assets, and blobs and reclaims
unreferenced content. The service doc owns that model, its retention windows,
and the GC reconciler. The app-facing contract is that `web-starter-app` stores
a media **reference** through the API, never stores an asset id in
`site_config`, and never deletes assets as part of a replacement.

## Blueprint

- `web-deploy-env/media-server/` — Go service source (`cmd/server`, `internal/*`), tests, `Dockerfile` (cgo/libvips build, libvips runtime).
- `web-deploy-env/templates/docker-compose.yml` — `media` service (`HOST_MEDIA_DATA_DIR` mounted at `/app/data/media`), backend network.
- `web-deploy-env/templates/Caddyfile` — `/media/public/*`, `/media/private/*`, `/media/uploads*`; `/media/api/*` blocked.
- `web-deploy-env/scripts/backup.sh` — consistent backup of every SQLite DB.
- `src/lib/media-client.ts` — typed server-side client.
- `src/app/api/media/upload-grant/route.ts` — admin check, then grant minting.
- `web-deploy-env/docs/media-server.md` — operations and API reference.
- `docs/features/media-admin.md` — how this app's admin panel uses the media service.

## Compliance

- [`rules/typescript-nextjs.md`](../../rules/typescript-nextjs.md) — server-first route handlers, strict typing, structured JSON errors, no `any`.
- `agent-dev-env/rules/database-standards.md` — snake_case schema, mapping at the data layer, parameterized queries, SQLite pragmas, consistent backups.
- `agent-dev-env/rules/container-standards.md` — non-root `developer`, slim image, no baked secrets.
- `agent-dev-env/rules/scripting-standards.md` — ShellCheck-clean scripts.
- `agent-dev-env/rules/documentation-standards.md` — Quick Start first, host vs container clarity.

## Abuse Resistance and Admin Control

Edge and service hardening — rate limits, transform capacity, upload caps,
storage quota, and edge rules — are owned by
[`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md).
The app exposes the tunable limits in **Admin → Media** (via
`PATCH /media/api/v1/settings`); environment values seed defaults on first boot
only.

