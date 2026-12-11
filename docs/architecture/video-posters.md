# Video Posters

- **Date:** 2026-12-08
- **Status:** Implemented
- **Feature owner:** `web-deploy-env/media-server` (generic capability); `web-starter-app` consumes it.

## Context

Autoplay background videos rendered a blank area until enough of the file arrived. The gap is visible on the private admin background because it is served `Cache-Control: private, no-store` and is re-fetched on each admin navigation. Browsers that defer or block autoplay may never replace the blank area.

The media server already accepted and served video, but its derivative pipeline was image-only. The app needed a still frame that is available immediately and can be attached to `<video poster>`.

## Design Decisions

### Generate at ingest, not on first read

Posters are extracted during `Ingest`, before the upload response returns. Lazy generation would move the decode cost to the first viewer and make the first playback slower; eager generation also turns extraction into upload validation, so a video with no decodable frame is rejected (`422`) instead of being stored unusable.

### Strategy + Adapter for extraction

`internal/poster` owns a narrow `Extractor` interface; `internal/poster/ffmpeg.go` is the ffmpeg/ffprobe adapter. This mirrors the existing `variants.Processor` strategy, keeps `os/exec` out of the ingest domain, and lets tests inject a fake extractor without ffmpeg.

The adapter runs under the existing transform semaphore, with a 15-second timeout, one thread, a minimal environment (no service tokens or signing keys), and a bounded stderr tail.

### Reuse the `variants` table

A poster is a `variants` row (`variant=poster`, `format=webp`) at `derivatives/<hash>/poster.webp`. The existing quota accounting, single-flight, file-deletion outbox, reconciliation, and blob dedupe apply unchanged. No schema migration is needed. The `poster` name is reserved from `MEDIA_VARIANTS`.

### Failure policy

- Decode failure: reject the upload (`422 video_decode_failed`). This is also video validation.
- Missing ffmpeg/ffprobe: reject (`503 video_pipeline_unavailable`).
- Seek offset at or past the duration: clamp to the midpoint, so a misconfigured offset still produces a poster.

### Configuration

`MEDIA_POSTER_WIDTH` (default 1280), `MEDIA_POSTER_QUALITY` (default 80), and `MEDIA_POSTER_SEEK_MS` (default 0). Width and quality are configurable because they affect bandwidth and visual quality; the frame offset is configurable for fade-ins. All three are documented only in `templates/.env.media.example`.

### Base images

`ffmpeg` is installed only in `media-server/Dockerfile` (runtime) and `Dockerfile.dev-base` (local development and real extraction tests). The shared Go runtime base (`Dockerfile.go-base`, used by auth as well) stays media-free. CI installs ffmpeg in the media job.

### App integration

The reference payload stays `{file, kind, mime}`. `src/lib/backgrounds.ts` resolves `poster.webp` from `kind`:

- Public videos: `/media/public/<id>/poster.webp`.
- Private videos: resolve both the video and poster from one reference-scoped capability; a missing poster only omits the poster URL.
- `MediaBackground` passes the URL to `<video poster>`.

### Existing videos

No startup or request-path backfill, per `migration-standards.md`. Re-uploading the same bytes fills in a missing poster (dedupe detects the blob and the ingest path adds the variant). Covering old media without re-upload is operator tooling, not runtime behavior.

## Blueprint

Media server (`web-deploy-env/`):

| File | Role |
|---|---|
| `media-server/internal/poster/poster.go` | Interface, request/result, sentinel errors, reserved name/file |
| `media-server/internal/poster/ffmpeg.go` | ffmpeg/ffprobe adapter, seek clamp, timeout, minimal env |
| `media-server/internal/ingest/ingest.go` | Eager poster extraction and transactional commit |
| `media-server/internal/store/store.go` | `IngestAssetWithVariant` |
| `media-server/internal/httpapi/reads.go` | Serve `poster.webp` for videos only |
| `media-server/internal/httpapi/api.go` | Serve `poster.webp` for videos only through the same reference capability as the video |
| `media-server/internal/config/config.go` | Poster width/quality/seek, reserved variant name |
| `media-server/Dockerfile` | ffmpeg in the media runtime image |
| `Dockerfile.dev-base` | ffmpeg for local development and tests |
| `.github/workflows/ci.yml` | ffmpeg for real extraction tests |
| `docs/media-server.md` | API, storage, security, and development behavior |
| `templates/.env.media.example` | Poster variables |

App (`web-starter-app/`):

| File | Role |
|---|---|
| `src/lib/backgrounds.ts` | `POSTER_FILE`, `publicPosterUrl` |
| `src/lib/private-backgrounds.ts` | `privateBackgroundUrls` with a reference capability |
| `src/components/media-background.tsx` | `<video poster>` |
| `src/app/page.tsx` | Public home background poster |
| `src/app/admin/layout.tsx` | Capability-gated private background poster |
| `src/app/admin/media/page.tsx` | Both admin previews |
| `src/app/api/admin/media/upload/route.ts` | 422/503 upload messages |
| `docs/features/media-admin.md` | App integration behavior |

## Compliance

- **`agent-dev-env/rules/container-standards.md`** — ffmpeg only in the media runtime image and the shared dev base; one apt layer with cache cleanup; runtime stays non-root with existing Compose hardening.
- **`agent-dev-env/rules/go-standards.md`** — standard-library `os/exec` adapter behind a consumer-owned interface; bounded native work under the existing semaphore; `-race` tests.
- **`agent-dev-env/rules/database-standards.md`** — no schema change; blob, asset, and poster row commit in one transaction; SQLite remains single-writer.
- **`agent-dev-env/rules/migration-standards.md`** — no runtime backfill, startup repair, or compatibility shim; existing videos are covered by re-upload or separate operator tooling.
- **`agent-dev-env/rules/env-standards.md`** — new variables are documented only in `templates/.env.media.example`; empty means default.
- **`agent-dev-env/rules/documentation-standards.md`** — submodule docs updated with the implementation; app docs describe only app wiring.
- **`agent-dev-env/rules/typescript-standards.md`** — pure URL helpers, payload validation at the media boundary, colocated tests.
- **`agent-dev-env/rules/git-workflow.md`** — submodule first, then the parent pointer; conventional commits; no pushes.
