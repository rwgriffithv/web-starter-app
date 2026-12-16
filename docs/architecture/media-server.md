# Media Server

- **Date:** 2026-12-11
- **Scope:** Shared media file server in `web-deploy-env/media-server/`, deployed as the `media` container alongside `app`, `auth`, `speech`, `caddy`, and `tunnel`.

## Context

Every site deployed with this framework serves media: at minimum a logo and landing image, commonly user uploads. Before this change the parent app had no media handling and the deployment toolkit only reserved a media directory. The goal was one small, common service that stores media, serves it efficiently, generates image derivatives, and exposes a clean HTTP API for any web app in the framework.

The service originally issued its own HMAC signed URLs and upload grants. That
made media a second credential issuer and could not express scoped reads,
multi-app minters, or auth-managed revocation. The 2026-12-11 cutover replaces
it with auth-issued capabilities: auth remains the only signer, media verifies
through JWKS (or optional introspection), and the service owns a general
capability contract rather than a demo app's roles or keys. Existing HMAC
credentials are not accepted and no data is migrated.

## Design Decisions

The media service lives in `web-deploy-env` rather than a third submodule because it is coupled to deployment assets (compose mounts, Caddyfile routes, backup script, base image) and because one bootstrap/update cycle per project is enough. Its internal architecture is documented in [`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md).

The app-level decision is that `web-starter-app` consumes the service over HTTP only:

- `src/lib/media-client.ts` is server-only and is the single management-API boundary.
- Home-page media is uploaded as `public` and served from the public namespace.
- Admin media is uploaded as `private`; the app server requests a short-lived `media_read_reference` capability from auth per render, and the browser receives only that scoped grant.
- The library uploader uses a browser-delivered `media_upload` capability with tus; the finalize route publishes the reference on the management plane.
- The app stores a **media reference** (`namespace`, key, `assetId`, opaque payload) through the media API; it never stores an asset id in `site_config` and never deletes assets as part of a replacement. The media service owns reference lifecycle and reclaims unreferenced assets after retention.
- Auth is the only capability signer. Media verifies locally through JWKS (introspection-capable per purpose); the app holds no media signing secret.

### Capability contract and purpose registry

Media owns a versioned contract (`internal/authcontract`) with four purposes:

| Purpose | Scope | Default / max TTL | Notes |
|---|---|---|---|
| `media_read_asset` | `asset_id`, optional `file` | 600 / 3600 s | One referenced asset and its derivatives. |
| `media_read_reference` | `namespace`, `key`, optional `file` | 600 / 3600 s | Resolves the live asset and requires it to match the URL. |
| `media_read_namespace` | `namespace`, optional `prefix`/`file` | 600 / 3600 s | Any referenced asset in a library/collection. |
| `media_upload` | `max_bytes`, `visibility`, optional `kind` | 900 / 3600 s | One bounded tus upload bound by `jti`. |

The deployment seed reads `GET /media/api/v1/capability-contract` with
`MEDIA_API_TOKEN`, creates absent purposes through auth's management API, and
fails closed if media-owned fields drift. Minters are additive: another app's
entries are preserved. Media never reads the auth purpose registry at runtime.

### Verification and revocation

Handlers consume a narrow verifier port; `internal/authcap` is the purpose
registry and adapter around `go-authkit`. Local JWKS verification is the
default. A purpose may require introspection, which needs a service client
secret with `canIntrospect` and gives immediate session/revocation checks.
The live media settings cap the lifetime of already-issued tokens:
`private_url_ttl` for reads and `upload_grant_max_ttl` for uploads. Local
verification does not check session liveness; TTL is the primary revocation
control, matching the old signed URL's bounded exposure.

### App/media boundary

The exposure classes for anonymous public reads, capability-gated private
reads/uploads, and the backend-only management API are owned by the
[Service Exposure Model](../../web-deploy-env/docs/service-exposure.md).

The app owns roles and decides whether to request a capability; auth signs it;
media enforces the scope. `MEDIA_API_TOKEN` remains a deployment management
credential for `/media/api/v1/*` (refs, settings, stats, contract, direct
upload) and is never sent to a browser. The browser receives only the
operation-scoped capability. Upload and reference publication are separate:
the capability authorizes bytes, then the app creates the reference through
the management API.

### Shared Go library

`web-deploy-env/go-authkit` owns strict JWT/JWKS parsing, the claim-schema
subset, contract types, and the bounded auth HTTP client. Auth keeps key
generation and signing; media keeps resource policy. There is no shared
verification service, so public reads do not depend on auth availability.

## Reference Registry and GC

The media service separates references, assets, and blobs and reclaims
unreferenced content. The service doc owns that model, its retention windows,
and the GC reconciler. The app-facing contract is that `web-starter-app` stores
a media **reference** through the API, never stores an asset id in
`site_config`, and never deletes assets as part of a replacement.

## Blueprint

- `web-deploy-env/media-server/` — Go service source (`cmd/server`, `internal/*`), tests, `Dockerfile` (cgo/libvips build, libvips runtime).
- `web-deploy-env/go-authkit/` — shared JWT/JWKS/capability/contract primitives used by auth, media, and speech.
- `web-deploy-env/templates/docker-compose.yml` — `media` service (`HOST_MEDIA_DATA_DIR` mounted at `/app/data/media`), backend network, backend auth URL.
- `web-deploy-env/templates/Caddyfile` — `/media/public/*`, capability-authorized `/media/private/*`, `/media/uploads*`; `/media/api/*` blocked.
- `web-deploy-env/scripts/backup.sh` — consistent backup of every SQLite DB.
- `src/lib/media-client.ts` — typed server-side management client.
- `src/lib/media-capabilities.ts` — scoped read/upload capability and private URL builders.
- `src/lib/media-contract.ts` — seed-time contract registration and drift validation.
- `src/app/api/admin/media/upload-capability/route.ts` — admin check and bounded upload capability mint.
- `src/app/api/admin/media/finalize/route.ts` — library reference publication.
- `web-deploy-env/docs/media-server.md` — operations and API reference.
- `docs/features/media-admin.md` — how this app's admin panel uses the media service.

## Compliance

- [`rules/typescript-nextjs.md`](../../rules/typescript-nextjs.md) — server-first route handlers, strict typing, structured JSON errors, no `any`.
- `agent-dev-env/rules/database-standards.md` — snake_case schema, mapping at the data layer, parameterized queries, SQLite pragmas, consistent backups.
- `agent-dev-env/rules/container-standards.md` — non-root `developer`, slim image, no baked secrets.
- `agent-dev-env/rules/scripting-standards.md` — ShellCheck-clean scripts.
- `agent-dev-env/rules/documentation-standards.md` — Quick Start first, host vs container clarity.
- `agent-dev-env/rules/seeding-standards.md` — idempotent contract registration through the auth management API; fail closed on drift.
- `agent-dev-env/rules/migration-standards.md` — destructive cutover; no HMAC fallback or compatibility alias.

Verification (2026-12-11): `go test ./...` in `go-authkit` and `auth-server`;
`go test -race ./...` in `media-server`; app lint, typecheck, test typecheck,
347 unit tests, config check, seed smoke test, production build; Playwright media
backgrounds and library specs on fresh auth/media/app databases (all four
purposes exercised, including tus upload/finalize).

## Abuse Resistance and Admin Control

Edge and service hardening — rate limits, transform capacity, upload caps,
storage quota, and edge rules — are owned by
[`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md).
The app exposes the tunable limits in **Admin → Media** (via
`PATCH /media/api/v1/settings`); environment values seed defaults on first boot
only.

