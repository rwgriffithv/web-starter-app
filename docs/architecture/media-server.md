# Media Server

- **Date:** 2026-12-05
- **Scope:** Shared media file server in `web-deploy-env/media-server/`, deployed as the `media` container alongside `app`, `caddy`, and `tunnel`.

## Context

Every site deployed with this framework serves media: at minimum a logo and landing image, commonly user uploads. Before this change the parent app had no media handling and the deployment toolkit only reserved a media directory. The goal was one small, common service that stores media, serves it efficiently, generates image derivatives, and exposes a clean HTTP API for any web app in the framework.

## Design Decisions

The media service lives in `web-deploy-env` rather than a third submodule because it is coupled to deployment assets (compose mounts, Caddyfile routes, backup script, base image) and because one bootstrap/update cycle per project is enough. Its internal architecture is documented in [`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md).

The app-level decision is that `web-starter-app` consumes the service over HTTP only:

- `src/lib/media-client.ts` is server-only and is the single boundary to the media API.
- Home-page media is uploaded as `public` and served from the public namespace.
- Admin media is uploaded as `private`; the admin layout signs a short-lived URL per request, so only an authenticated admin ever receives one.
- The app stores a **media reference** (`namespace`, key, `assetId`, opaque payload) through the media API; it never stores an asset id in `site_config` and never deletes assets as part of a replacement. The media service owns reference lifecycle and reclaims unreferenced assets after retention.

## Reference registry and GC

The media service separates three levels:

```
reference -> asset -> blob
```

- A **reference** is an app-owned key that makes an asset live. One asset can have many references; moving a key to another asset is one transaction.
- An **asset** is one upload instance with its own visibility and lifecycle timestamps.
- A **blob** is immutable content, deduplicated by SHA-256.

There is no app-facing soft-delete. Removing the last reference makes the asset unreadable immediately, keeps its bytes for `unreferenced_retention_days`, and allows re-referencing during that window. Never-referenced uploads expire after `orphan_grace_hours`.

GC remains a mark-and-sweep reconciler because SQLite metadata and filesystem bytes cannot commit atomically. Normal operations are transactional; metadata purges enqueue file deletions in a durable `file_deletions` outbox; and a per-hash lifecycle lock prevents an ingest and a purge from racing on the same content hash. Maintenance tasks are independent: purge unreferenced assets, reclaim orphan blobs, drain the outbox, reconcile filesystem leftovers, sweep expired tus uploads and grants, sweep temp files, and report missing originals without deleting metadata.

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

## Abuse Resistance Plan

Threat ranking: memory/CPU exhaustion from image transforms > disk growth > rate-limit bypass > origin hammering > connection abuse > grant replay. Enforcement is layered (Cloudflare → Caddy → media server), with the media server owning what can be expressed in code.

### Phase 1 — Application hardening (done)

- [x] Per-IP fixed-window limits per route class (public/private/upload/api), keyed on the client IP resolved per [`web-deploy-env/docs/client-ip.md`](../../web-deploy-env/docs/client-ip.md) (no `X-Forwarded-For` spoofing).
- [x] Transform semaphore with bounded queue; excess requests return 503 instead of exhausting memory.
- [x] Node HTTP timeouts (`requestTimeout`, `headersTimeout`, `keepAliveTimeout`).
- [x] Runtime-configurable settings stored in SQLite (rate limits, upload cap, quota, TTL, transform capacity, retention).

### Phase 2 — Edge and ingress (done in repo; dashboard steps documented)

- [x] Tunnel-only ingress: Caddy publishes no host ports.
- [x] Cloudflare cache rule for `/media/public/*`, one rate-limit rule for `/media/private/*`, and WAF guidance in `docs/cloudflare-setup.md`.

### Phase 3 — Storage safety (done)

- [x] Storage quota checked at upload creation and ingest (507 when exceeded).
- [x] Single-upload grants bound to one tus upload (reused across its PATCH/HEAD requests).
- [x] Maintenance GC endpoint: purges unreferenced assets after their grace/retention window, reclaims blobs no asset references, drains the durable file-deletion outbox, clears stale grants and temp files, sweeps orphan tus uploads, and reconciles content-addressed files with no blob row after a configurable grace window.

### Phase 4 — Observability and tuning (done)

- [x] Counters and storage stats via `GET /media/api/v1/stats`.
- [x] Guidance: parent projects should run a load test representative of their
  deployment before tuning limits. This repository does not ship a load-test
  script.

### Admin control

All tunable limits are editable from **Admin → Media** in the web app (via `PATCH /media/api/v1/settings`) or through the authenticated media API. Environment variables only seed defaults on first boot.

