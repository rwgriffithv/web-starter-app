# Project Structure

- **Date:** 2026-12-27
- **Scope:** Directory-level overview with key file annotations

## Directory Tree

```
web-starter-app/
├── .devcontainer/          # Devcontainer config; base/ is symlinked from agent-dev-env
├── .opencode/              # OpenCode agent runtime config and skills
├── agent-dev-env/          # Git submodule: agentic development toolkit
├── web-deploy-env/         # Git submodule: deployment infrastructure (Docker, Caddy, cloudflared)
├── data/                   # Persistent service data (gitignored)
│   ├── app/                # App storage: SQLite DB
│   ├── media/              # Media service storage: originals, derivatives, media.db
│   ├── auth/               # Auth service storage: auth.db and signing keys
│   ├── speech/             # Speech service config storage: settings, phrase profiles, and schema metadata (speech.db)
│   └── message/            # Message service storage (message.db; schema owned by web-deploy-env/docs/message-server.md)
├── backups/                # Backup archives from backup.sh (gitignored)
├── public/                 # Static assets served by Next.js
├── scripts/                # Utility scripts (dev runner, config checks, E2E wrapper, one-shot seed)
├── src/                    # Application source code (Next.js App Router)
│   ├── app/                # Pages, layouts, API routes; messages/ + admin/messages/ feature folders
│   ├── components/         # Reusable UI components (including media picker, tag editor/assignment/filter, uploaders, and grid)
│   ├── lib/                # Shared utilities (db/roles, auth + auth-client, media client/library/boundary/input/action errors, speech, message client/capabilities/contract/crypto/groups/labels/audiences/broadcasts/recipients/server, app-origin, site config)
│   └── test/               # Vitest setup
├── docs/                   # Architecture and feature documentation
├── e2e/                    # Playwright end-to-end tests
│   └── support/            # Shared E2E helpers (message service/auth setup, fake SMTP sink)
├── .env                    # Shared deployment values (gitignored; created by bootstrap)
├── .env.app                # App runtime values (gitignored; bootstrap + setup.sh)
├── .env.seed               # Seed-only first-admin and initial profile values (gitignored; bootstrap + setup.sh)
├── .env.media              # Media service values (gitignored; created by bootstrap)
├── .env.auth               # Auth service values (gitignored; created by bootstrap)
├── .env.speech             # Speech service values (gitignored; created by bootstrap)
├── .env.message            # Message service values (gitignored; created by bootstrap)
├── .env.remote-dev         # Optional remote shell env (gitignored; created by init)
├── .npmrc                  # npm engine-strict install guard
├── .nvmrc                  # Host/CI Node pin (26.15.0)
├── .dockerignore           # Synced from web-deploy-env/templates/.dockerignore
├── Dockerfile              # Synced from web-deploy-env/templates/Dockerfile.ts
├── docker-compose.yml      # Synced from web-deploy-env/templates/
├── Caddyfile               # Synced from web-deploy-env/templates/
├── deploy.sh               # Symlink → web-deploy-env/scripts/
├── down.sh                 # Symlink → web-deploy-env/scripts/
├── backup.sh               # Symlink → web-deploy-env/scripts/
├── restore.sh              # Symlink → web-deploy-env/scripts/
├── remote-dev.sh           # Symlink → agent-dev-env/scripts/ (optional remote shell)
├── setup.sh                # Submodule initialization orchestrator
├── vitest.config.ts        # Vitest configuration
├── playwright.config.ts    # Playwright configuration
├── next.config.mjs         # Next.js configuration
├── tsconfig.json           # TypeScript strict-mode config
├── tsconfig.seed.json      # Node16-resolution build for the production seed command (dist/)
├── package.json            # Dependencies and scripts
├── AGENTS.md               # Project agent instructions
├── LICENSE
└── README.md
```

## Key Directories

| Directory | Purpose |
|---|---|
| `src/app/` | Next.js App Router pages and API routes (`layout.tsx`, `page.tsx`, `route.ts`), including unified `/messages/conversations*`, inbox/outbox, threads, settings, crypto components, and `/admin/messages` |
| `src/components/` | Reusable client/server components with colocated `*.test.tsx` unit tests, including `media-picker.tsx`, `media-tag-editor.tsx`, `background-uploader.tsx`, `library-uploader.tsx`, and `media-library-grid.tsx` |
| `src/lib/` | Server-only utilities (`db.ts`, `schema.ts`, `auth.ts`, `auth-client.ts`, media client/library/tag/action-error/input helpers and contracts, speech clients and contracts, message contract/client/capabilities/crypto/content/store/groups/labels/audiences/broadcasts/recipients/sender/server helpers, `app-origin.ts`) with colocated unit tests; client-safe media types/URL helpers live in `media-admin-types.ts`/`media-manifest.ts`/`media-delivery.ts`, client-safe protocol primitives in `message-crypto-protocol.ts`, and browser-only crypto in `message-crypto-browser.ts` |
| `scripts/` | Utility scripts: the dev runner (`dev.mjs`), config and Node pin checkers, the E2E wrapper, and the one-shot seed entry (`seed.ts`) |
| `docs/architecture/` | ADRs and design records for architectural decisions |
| `docs/features/` | Feature specifications (auth, admin, media, speech, messages, health, error handling) |
| `e2e/` | Playwright E2E specs (`*.spec.ts`), including `messages.spec.ts` (E2EE/managed/plaintext, admin read-only/retry, notification prefs/SMTP, P19 threads/board, broadcast composer runner, cursor recovery, auth wipe), `media-backgrounds.spec.ts`, `media-library.spec.ts`, `media-picker.spec.ts` (Upload/Browse, tags/search, Public/Private tabs, visibility isolation, target tag clearing), and `support/` helpers (message setup/DB inspection, fake SMTP sink, media capability helpers) |
| `data/` | Service data roots (gitignored): `app/` (SQLite DB with roles, site config, and E2EE metadata/prepared-send cache), `media/` (originals, derivatives, `db/media.db`), `auth/` (`db/auth.db` and keys), `speech/` (config-only `db/speech.db`), `message/` (message service data and `db/message.db`; schema owned by `web-deploy-env/docs/message-server.md`) |
| `dist/` | Compiled one-shot seed command copied into the app image (gitignored build artifact) |
| `backups/` | Backup archives written by `backup.sh` (gitignored) |

Architecture documents are named `<kebab-case-topic>.md`; do not prefix the
filename with a date. Record the date in the document's `**Date:**` line.

## Message Feature Files

The message UI spans these parent modules (see
[`docs/features/messages.md`](../features/messages.md)):

| Path | Role |
|---|---|
| `src/lib/auth-client.ts` | Auth service client, including `updateOwnProfile` (`PATCH /auth/api/v1/me`), admin users keyset/offset support, bounded admin user search (limit ≤100, non-deleted, newest-first), and optional lookup timeouts used by message recipients/labels/directory hydration |
| `src/lib/message-client.ts` | Server-only runtime-guarded message client, normalized errors, and inbox/outbox (sealed cursor pagination), group/member (fresh direct-group create), thread/participant (first-reply `POST /threads`), explicit-protection sends, audience metadata/entries/seal/delete, sender failed-fanout retry, read-only admin fan-out, notification address/preferences, self moderation status/acknowledgement, admin moderation block list/directory/users/warnings/bans/events, and paginated outbox operations |
| `src/lib/message-capabilities.ts`, `src/lib/message-contract.ts` | Server-only claim validation and capability minting (`message_box` boxes + group scope, `message_send` budgets, `message_notifications`, owned-only `message_group_manage`, `message_moderation` action `status`/`acknowledge`) and seed-time contract validation/registration for the five purposes at revision 3 |
| `src/lib/message-moderation.ts` | Parent-side payload text extraction for transient `moderationText`, block-word list parse/format, reason/duration validation, and self-action guards; the service owns normalization/matching/enforcement |
| `src/lib/message-crypto-protocol.ts`, `src/lib/message-content-crypto.ts`, `src/lib/message-crypto-store.ts`, `src/lib/message-crypto-browser.ts` | Client-safe canonical envelope/serializer/AAD/guard constants, server-only `MESSAGE_CONTENT_KEY` managed/plaintext codec, server-only app SQLite identity/backup/wrap/prepared-send store and cleanup/reset rules, and browser-only WebCrypto X25519/Ed25519+HKDF/AES-GCM identity/backup/group-wrap/envelope APIs with IndexedDB storage |
| `src/lib/message-recipients.ts`, `src/lib/message-sender.ts`, `src/lib/message-groups.ts` | Server-only username grammar, active/non-banned/non-deleted eligibility, bounded resolution helpers, bounded sender display-name snapshots, and group policy/protection/title/runtime-limit/grant/budget helpers |
| `src/lib/message-labels.ts`, `src/lib/message-audiences.ts`, `src/lib/message-broadcasts.ts` | Server-only label catalog/non-admin cap with strict normalization, staged explicit-audience wrappers/creator-scoped cleanup sweep, and bounded broadcast composer records (owner/status/revision CAS, content/id rotation, terminal-only pruning, auto-runner) helpers |
| `src/lib/app-origin.ts` | Server-only canonical `PUBLIC_ORIGIN` parser for verification and default-root notification links |
| `src/lib/message-server.ts` | Server-only conversation access/readiness/decode helpers (managed/plaintext server view, E2EE opaque, sender retry/reserve preconditions) |
| `src/app/messages/` | Layout/loading with the moderation status banner/dismiss control, shared conversation-form/pagination/labels/format/error/nav helpers, inbox, delivery detail, unified `conversations` list/detail, flat `threads/[id]`, outbox + sender retry, `new`, `settings` (display name, notification address/preferences/mutes, E2EE identity/recovery/reset), `crypto/` components, and confirm routes |
| `src/app/admin/messages/` | Admin stats/settings/GC + structured non-JSON label catalog editor page, read-only groups/failed-fan-out page (approved managed/plaintext decode), plaintext composer/broadcast auto-runner page, moderation block-word list/directory/user/warning/ban/events page, Server Actions, and client forms |
| `e2e/support/fake-smtp.mjs`, `fake-smtp-core.mjs`, `messages.ts` | Test-only SMTP capture sink, pure mail/exchange helpers, and message/auth/admin/E2E setup including app/message SQLite inspection and service token helpers |
| `e2e/messages.spec.ts`, `e2e/admin-mobile.spec.ts` | Serial message E2E flows (capabilities/old-route gates, plaintext/managed/E2EE flows, recovery/restore/P21 reset, three-way admin read-only/P15 decode/sender retry, recipient notification prefs/mutes/metadata-only SMTP, P19 board-style threads/flat replies, admin broadcast auto-runner, block-word filtering, manual warnings/messaging bans and the moderation directory with E2EE boundary, cursor recovery, auth wipe) plus admin mobile/accessibility |

## Media Feature Files

The media admin UI spans these parent modules (see
[`docs/features/media-admin.md`](../features/media-admin.md); service
schema/API/normalization/search/limits/reset stay owned by
[`web-deploy-env/docs/media-server.md`](../../web-deploy-env/docs/media-server.md)
and [`docs/api-response-contracts.md`](../../web-deploy-env/docs/api-response-contracts.md)):

| Path | Role |
|---|---|
| `src/lib/media-client.ts` | Server-only runtime-guarded management client for assets/uploads/manifests/settings, references (required `ref.tags`), unified tags/CRUD, reference tag replacement, strict filter serialization (repeated `kind`, `q`, `tag`, `visibility`), bounded timeouts/cancellation, and stable service error/body mapping |
| `src/lib/media-library.ts` | App-level library view assembly: namespace/`library:` prefix scoping, bounded server-paginated visibility/tag/search listing and tag pages, skip/log malformed or cross-visibility entries, namespace-owned tag read/rename/delete checks, reference-tag replacement reconciliation, and library delete |
| `src/lib/media-admin-types.ts`, `src/lib/media-input.ts`, `src/lib/media-action-errors.ts` | Client-safe shared action/result/view types and picker target/visibility keys; server-side bounded input validators (tag ids/arrays, raw query code points, pagination, kinds/targets); safe action error mapping/logging that suppresses expected validation/conflict/rate-limit logs and never logs user content |
| `src/lib/backgrounds.ts`, `src/lib/private-backgrounds.ts`, `src/lib/private-media.ts` | Background reference reads/writes (target writes send `tags: []`), fail-closed private views, and public/private capability URL scopes |
| `src/components/media-picker.tsx` | Reusable Upload/Browse picker with target visibility context, streaming upload + finalize, tag selection and tag filtering, filename/kind search, pagination, local unavailable/error states, pending protection, and timeout reconciliation |
| `src/components/background-uploader.tsx` | Home/Admin background wrapper forwarding picker preloads and target/accept props |
| `src/components/media-tag-editor.tsx` | Tag CRUD/search/pagination editor, searchable paginated tag filter with URL navigation, and per-card tag assignment with server-prop sync |
| `src/components/library-uploader.tsx`, `src/components/media-library-grid.tsx` | Visibility-aware multi-file tus uploader (capability/metadata/finalize/errors) and responsive cards with visibility-specific delivery scopes, tags, assignment, pending derivative polling, and delete |
| `src/app/admin/media/actions.ts`, `src/app/admin/media/library/actions.ts` | Dedicated `"use server"` modules for background/settings and picker browse/tag/select/reconcile actions, plus library delete/tag CRUD/tag-assignment actions; admin checks, bounded inputs, structured results, revalidation |
| `src/app/admin/media/page.tsx`, `src/app/admin/media/library/page.tsx`, `src/app/admin/media/library/params.ts` | Background pickers with bounded browse/tag preloads; Public/Private tabbed library page with URL-state contract (`visibility`, `q`, `tag`, `offset`), active tag validation, filters/empty/error/past-end states, visibility-aware upload and delivery |
| `src/app/admin/media/asset/[id]/page.tsx` | Asset detail with public/private delivery, tags, manifest/derivative details, and pending polling |
| `src/app/api/admin/media/upload/route.ts`, `finalize/route.ts` | Existing HTTP integration boundary: admin + same-origin streaming upload staging (`{assetId}` only) and JSON finalize for picker background targets or library tabs with tags, idempotence, rollback/cleanup/orphan semantics, and structured errors |
| `src/app/api/admin/media/upload-capability/route.ts`, `derivative-status/route.ts` | Visibility-aware tus capability minting with live limits/per-user limit and validated manifest status polling |
| `src/app/globals.css` | Scoped Admin media picker/tag/tab/filter styles using existing tokens, responsive layout, `focus-visible`, and reduced-motion rules |
| `src/lib/media-import-boundary.test.ts`, `src/lib/media-client.test.ts`, `src/lib/media-library.test.ts`, `src/lib/media-input.test.ts`, `src/lib/media-action-errors.test.ts`, component/route/page tests | Runtime guard/filter/action client tests, library pagination/tag ownership tests, bounded-input/error/log-privacy tests, picker/tag-editor/grid/uploader/background component tests, route/page tests, and client/server token/import/CSS boundary checks |
| `e2e/media-backgrounds.spec.ts`, `e2e/media-library.spec.ts`, `e2e/media-picker.spec.ts` | Playwright flows for background uploads/picker/target tag clearing, Public/Private library tabs/search/tag filter/isolation, picker upload/browse/search/tag cleanup, visibility separation, and post-action assertions |

## Template Sync

Root-level infrastructure files (`Dockerfile`, `.dockerignore`,
`docker-compose.yml`, `Caddyfile`) and the lifecycle scripts are installed by
`web-deploy-env` at bootstrap; `.env*` files are created from their examples.
The copy-vs-symlink contract, env initialization semantics, and the exact
source for every file are owned by
[`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md)
and [`web-deploy-env/README.md`](../../web-deploy-env/README.md). The parent
does not maintain a second sync table.
