# Messages

- **Date:** 2026-12-29
- **Scope:** Parent message UI, Go BFF/server crypto, and integration with the
  shared message service

## Overview

Messages are a client-rendered Vue feature backed by the app-owned Go server.
The browser never calls `message-server` directly: there is no Caddy route, no
CORS, and no `/message/*` proxy. The message service stores one bounded opaque
envelope per message and owns durable groups/memberships, flat threads,
send-time audiences, fan-out, deliveries, retention/GC, notification email
jobs, recipient preferences, block-word list, manual warnings, messaging bans,
moderation directory aggregate, and audit history. The app owns identity/display
resolution, roles, label configuration, UI behavior, E2EE/managed content
crypto, transient moderation text extraction, bounded auth search/hydration for
the directory, crypto/prepared-send PostgreSQL tables, and broadcast operation
records. Service schema, settings, moderation matching/bounds, cursor format, GC
rules, and host verification are owned by
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).

## Message Modes and Crypto

- **Canonical protocol** (`client/src/lib/message-crypto-protocol.ts`, shared with the
  Go codec/miniature fixture and `client/src/lib/message-crypto-browser.ts`): Preset A
  fixed bounds — payload JSON ≤65,536 bytes, subject 1–200 UTF-8 bytes, body
  1–16,384 bytes, optional `data` canonical JSON object ≤16,384 bytes, optional
  `actionUrl` absolute `http(s)` ≤2,048 bytes, optional `sourceRef` 1–128
  bytes; envelope canonical unpadded base64url ≤174,763 chars / decoded
  ≤131,072 bytes. Wire fields: `kind`, `subject`, `body`, optional `data`,
  `actionUrl`, `sourceRef`; optionals are absent rather than null, unknown or
  duplicate keys reject, `data` keys sort recursively, lone surrogates reject,
  and JSON escaping is deterministic. Strict canonical base64url rejects
  padding, whitespace, and non-zero trailing bits.
- **E2EE** (`client/src/lib/message-crypto-browser.ts`): suite
  `bcs1-x25519-ed25519-aes256gcm-hkdf-sha256` uses WebCrypto X25519/Ed25519 +
  HKDF-SHA-256 + AES-256-GCM. Browser-only keys live in IndexedDB by `auth_sub`.
  Browsers without these primitives fail closed (no plaintext downgrade). Key
  recovery uses a user-held recovery key/backup; group keys are wrapped per
  recipient and stored in `message_crypto_group_wraps`; group wrap setup/repair
  is explicit. Identity reset (P21) is a CAS reset that deletes only wraps where
  the caller is recipient, keeps wraps they created for others, blocks repairing
  wraps into groups predating the current identity, and does not revoke old
  keys — old content becomes unreadable to the reset caller.
- **E2EE conversation deletion:** `DELETE /api/messages/groups/{id}` calls
  message-server `DeleteGroup` first, then deletes every
  `message_crypto_group_wraps` row for that group in one local parent
  transaction. Retrying is idempotent; no cross-database transaction is used.
  Wrap setup and repair endpoints reject deleted groups before roster/store
  work. Deleting wraps is intentional crypto-shredding: deleted E2EE history is
  permanently unreadable through the app, while ciphertext may remain in
  message-server until GC hard-purges soft-deleted empty groups. UI deletion
  confirmation and deleted notices state this explicitly (non-E2EE readable
  history is unchanged); outbox detail always includes boolean `groupDeleted`.
  Already-copied keys/plaintext are outside revocation. Wrap cleanup is
  parent-owned per conversation deletion; there is no cross-service purge
  signal.
- **Managed** uses app-only `MESSAGE_CONTENT_KEY` plus the optional bounded
  previous-key ring configured only in `.env` and forwarded only to the app
  container. Bootstrap generates the active key when missing; the previous-key
  ring and maximum are optional operator-supplied values. Variable/default
  comments and layering are owned by
  [`web-deploy-env/deploy/compose/.env.example`](../../web-deploy-env/deploy/compose/.env.example)
  and [`configuration.md`](../architecture/configuration.md); key format, ring
  validation, encrypt/decrypt semantics, and startup failures are owned by
  `server/internal/config` and `server/internal/messages`; config-check
  placement/isolation/default-drift checks are described in
  [`configuration.md`](../architecture/configuration.md#the-config-checker-validates-the-contract).
  **Manual rotation/retirement runbook:** generate a new active key, move the
  prior active key into `MESSAGE_CONTENT_PREVIOUS_KEYS`, apply the stable
  `.env` change through the owning deployment lifecycle (Compose redeploys the
  app; K3s runs its bootstrap-then-deploy lifecycle so the stable
  `app-runtime-secrets` Secret is refreshed; see
  [`web-deploy-env/docs/lifecycle-scripts.md`](../../web-deploy-env/docs/lifecycle-scripts.md#env-initialization)),
  verify old/new reads and new writes, then remove an old key only after every
  managed envelope using it is expired/deleted or data is intentionally reset.
  There is no scheduled/automatic rotation, envelope key ID, backfill,
  re-encryption, or key logging; removing a needed key fails closed.
- **Plaintext** is explicit per send; the envelope remains canonical and
  server-readable.
- **Server codec/store** lives in `server/internal/messages/` and
  `server/internal/store/`; unit tests consume the shared conformance fixture
  `server/internal/messages/testdata/crypto-vectors.json` alongside Vitest.

## Moderation and Notifications

- **Service-owned policy:** the message service owns block-list schema/bounds,
  deterministic normalization and literal matching, inspected fields, rejection
  before persistence, manual warning lifecycle, messaging-ban enforcement
  matrix, duration/reason bounds, stable error codes, and admin moderation
  API/directory behavior; see
  [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#block-word-moderation-manual-warnings-and-messaging-bans).
  A block match rejects app-readable sends/display names with
  `403 content_blocked` before persistence and stores/delivers/logs nothing —
  no message, delivery, email/fan-out job, warning, event, ban, or idempotency
  tombstone. There are no warn rules, automatic warnings, or automatic bans;
  E2EE content is never scanned.
- **Transient moderation text:** for app-readable capability envelope sends,
  `client/src/lib/message-moderation.ts` (and the Go equivalent) extracts user-authored
  searchable text from the validated payload — `subject`, `body`, and
  recursively sorted string values in `data`, joined by line breaks — passed as
  bounded transient `moderationText` for `plaintext`/`managed` sends. For
  `managed`, this caller-supplied extract is a trust boundary, not a
  cryptographic binding to ciphertext. E2EE sends never include it; the service
  excludes it from hashes, storage, responses, logs, and errors, and idempotent
  replays skip moderation.
- **Error mapping:** `client/src/features/messages/errors.ts` maps
  `content_blocked`, `messaging_banned`, `invalid_lexicon`, `lexicon_conflict`,
  `invalid_reason`, `invalid_duration`, `warning_not_active`, and
  `user_not_banned` to clear user/admin messages before generic fallbacks.
- **Direct and group sends:** messages support direct sends, durable groups
  (Direct/Group terminology), flat threads, explicit audiences, staged
  broadcast records, and notification email through the message service.
  Group administration is under `/admin/messages/groups`; moderation is under
  `/admin/messages/moderation` and per-user moderation badges/actions live on
  `/admin/users` alongside account bans.
- **Failed fanout:** admins see failed fan-out metadata read-only with no retry
  control. Only the original human sender can retry their own failed job through
  `POST /message/api/v1/outbox/{message_id}/fanout/retry` using `message_box`
  `box: "outbox"`; wrong sender/cross-app/missing/service-token rows return 404.
  Already-queued retry is idempotent; retries reset the attempt cycle and are
  send-class rate limited; outside failure retention returns
  `fanout_not_retryable`. Service-token messages have no sender auth subject and
  stay worker/GC only.
- **Notification address/preferences API:** address verification and
  preferences use `message_notifications` (`action: "manage"`). Preferences are
  caller-only with strict shape
  `{direct, group, thread, mutedDirect, mutedGroup, mutedThread}`; absent rows
  default enabled and empty mute lists. PUT is full replacement with no
  unknown/null fields; mute arrays are canonical no-whitespace JSON arrays of
  1–128 visible user authSubs, unique, sorted by UTF-8 bytes, max 500 per
  category. The service does not verify a muted sender exists. Notification
  email is metadata-only (link/origin context, never content); SMTP config
  lives in `.env.message`.

## Capabilities and Contracts

Message capabilities are minted and used entirely server-side; the browser
never receives a message capability, service token, cursor key, or content key.
Contract revision 3 registers five purposes:

| Purpose                 | Claims                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `message_box`           | `box`: `inbox`/`outbox`/`both`/`none`, optional `group_scope`: `member`/`all` (admin reads use `all`; sender retry uses `outbox`) |
| `message_send`          | `max_recipients` 1–1,000,000 (default 1 for direct; runtime group/thread/audience budget enforced at add/seal/send)               |
| `message_notifications` | exact `{action: "manage"}`                                                                                                        |
| `message_group_manage`  | `scope: "owned"` only, `max_members` 1–1,000,000                                                                                  |
| `message_moderation`    | `action: "status"` or `"acknowledge"`                                                                                             |

The Go seed fetches the service contract during initialization, fails closed on
owned drift, creates absent purposes, and unions the app client as a minter; an
unset `MESSAGE_SERVICE_URL` skips registration cleanly. See
[auth-initialization.md](../architecture/auth-initialization.md).

## Routes and Views

| Route                                      | Guard                                      | Content                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/messages`                                | Signed-in state rendered; no auto-redirect | Messages landing/navigation                                                                                                                                                                                                                            |
| `/messages/new`                            | Signed-in state rendered                   | Direct message/Group creation (`?type=group` supported)                                                                                                                                                                                                |
| `/messages/inbox`, `/messages/inbox/:id`   | Signed-in state rendered                   | Inbox list/detail with state updates and soft delete                                                                                                                                                                                                   |
| `/messages/outbox`, `/messages/outbox/:id` | Signed-in state rendered                   | Outbox list/detail with sender-only failed-fanout retry                                                                                                                                                                                                |
| `/messages/threads/:id`                    | Signed-in state rendered                   | Flat thread replies                                                                                                                                                                                                                                    |
| `/messages/:id`                            | Signed-in state rendered                   | Durable group/conversation detail, members, wraps, sends                                                                                                                                                                                               |
| `/messages/settings`                       | Signed-in state rendered                   | Display name, notification address/preferences/mutes, E2EE identity/recovery/backup/reset                                                                                                                                                              |
| `/messages/settings/confirm`               | Public confirm link                        | Notification address confirmation                                                                                                                                                                                                                      |
| `/messages/conversations`                  | Redirect                                   | Redirects to `/messages`                                                                                                                                                                                                                               |
| `/admin/messages`                          | Admin guard                                | Stats cards (including exact 15-key counters and GC summary), service-driven settings, structured label catalog + non-admin member cap, async GC trigger/status polling, failed-email list/retry, moderation link; every mutation re-checks admin role |
| `/admin/messages/groups`                   | Admin guard                                | Read-only group/conversation administration and failed fan-out metadata                                                                                                                                                                                |
| `/admin/messages/moderation`               | Admin guard                                | Block-word list editor with revision CAS; searchable/filterable/sortable moderation directory; user lookup/detail/history; warnings/revoke; bans/unbans; cursor-paginated audit events                                                                 |
| `/admin/messages/broadcast`                | Admin guard                                | Broadcast composer auto-runner/records                                                                                                                                                                                                                 |

Signed-out visits show a sign-in prompt and fetch no message data; signed-out
mutation endpoints reject with an authorization error. Admin views are protected
by the centralized router guard and server-side admin checks.

`/messages/**` layout state (`configured`, `moderationStatus`, and loading
state) is owned by the Pinia setup store in `client/src/features/messages/store.ts`.
`MessagesLayoutShell.vue` loads it on mount and auth-identity changes and resets
it when the layout unmounts.

## Server Modules and Boundaries

| Path                                                                                                    | Role                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/internal/http/messages_routes.go`, `admin_routes.go`                                            | Message and admin message HTTP handlers, authorization, same-origin checks, response envelopes                                                |
| `server/internal/messages/`                                                                             | Message crypto protocol/codec, canonical JSON/AAD/envelope, shared conformance fixture, moderation extraction helpers                         |
| `server/internal/clients/message.go`                                                                    | Server-only message service client, capability minting, normalized errors, bounded timeouts                                                   |
| `server/internal/store/`                                                                                | App PostgreSQL crypto identity/backup/group-wrap/prepared-send tables, CAS/cleanup, roles/site config, maintenance/transition fencing         |
| `server/internal/media/`, `server/internal/store/`                                                      | Bounded auth/media/manifest helpers used by message views                                                                                     |
| `client/src/features/messages/`                                                                         | Feature API, types, stores, views, components, browser crypto/protocol helpers, drafts/moderation/sender helpers                              |
| `client/src/lib/message-crypto-*.ts`, `message-drafts.ts`, `message-moderation.ts`, `message-sender.ts` | Client-safe pure/helper modules (protocol, browser crypto, drafts, moderation extraction, sender normalization)                               |
| `scripts/config-check.mjs`                                                                              | Configuration contract checker; key-ring placement/isolation/default-drift rules live in [configuration.md](../architecture/configuration.md) |

## Message GC and Admin Email Visibility

The message service owns durable async GC behavior, run-state lifecycle,
coordinator/scheduling, settings/retention, email claim/backoff, and reset
constraints in
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md#settings-and-retention).
Exact GC run/status, admin email list/retry, and closed 15-key stats wire shapes
are owned by
[`web-deploy-env/docs/api-response-contracts.md`](../../web-deploy-env/docs/api-response-contracts.md).

Statistics distinguish per-serving-replica counters/uptime/GC values from shared
PostgreSQL database totals (messages, deliveries, addresses, preferences,
tombstones, email jobs). The parent BFF mirrors those contracts:
`POST /api/admin/messages/gc` returns `202 {run}` and
`GET /api/admin/messages/gc` returns `{run}` or `{run:null}`.
The admin UI polls while running, issues one status probe after transient eager
failure, guards stale responses/unmounts, emits completion once per observed
`runId`, and shows failed/interrupted copy. Parent maintenance leadership is
serialized through a PostgreSQL advisory lock with a durable `maintenance_runs`
row and per-batch fencing token, and expired prepared sends are purged in
bounded DB-time batches; admin label/cap/broadcast writes use transactional
PostgreSQL locks/CAS.
Failed email jobs are read through
`GET /api/admin/messages/email-jobs?state=failed&limit=&cursor=` (`{jobs,nextCursor}`)
and retried through `POST /api/admin/messages/email-jobs/{id}/retry`
(`{success:true}`); parent maps `invalid_email_state` to `409`, and rows never
expose addresses, delivery IDs, tokens, or verification URLs. The parent
maintenance loop cleans expired prepared sends only; it does not purge sends
after GC.

## Content Key and Configuration

`MESSAGE_CONTENT_KEY` and the optional rotation key ring are app-only `.env`
values generated/operator-supplied/forwarded/isolated as described in
[`configuration.md`](../architecture/configuration.md#design-decisions):
bootstrap generates the active key when missing, while
`MESSAGE_CONTENT_PREVIOUS_KEYS` and `MESSAGE_CONTENT_MAX_KEYS` are optional
operator-supplied values. `setup.sh` never copies them into
`.env.app`/`.env.seed`, and local dev/E2E/seed environments strip app-only
content keys from non-app children. `npm run config:check` validates the
configured `.env` managed content-key and key-ring shape, documented default
drift, and app-only Compose/example isolation; it is a contract check, not a
deployment preflight. The manual rotation/retirement runbook is above;
`MESSAGE_API_TOKEN` remains required by message-server and
`MESSAGE_CURSOR_KEY` is generated in `.env.message`; neither reaches the
browser.

## Breaking Changes and Reset

Breaking message/auth contract changes require a destructive auth + message
data reset (guarded `--reset-schemas auth,message` / app reset as applicable)
and cleanup of all `auth_sub`-keyed app rows; see
[auth-initialization.md](../architecture/auth-initialization.md#destructive-auth-datacontract-reset-and-e2ee-cleanup).
There is no migration or compatibility path.
