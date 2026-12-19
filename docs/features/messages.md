# Messages

- **Date:** 2026-12-19
- **Scope:** Signed-in inbox/outbox, point-to-point sending and replies, forwarding-address settings, and the admin message panel — backed by the shared `message-server` service

## Overview

The message UI is a server-first Next.js App Router feature. Server Components
render every read, Server Actions perform every mutation, and small Client
Components own only pending/confirm/input state. The browser never calls
`message-server` directly: there is no Caddy route, no CORS, and no
`/message/*` proxy.

All message data goes through server-only modules:

| Module | Responsibility |
|---|---|
| `src/lib/message-client.ts` | Runtime-guarded client for message list/detail/send/address/settings/stats/GC envelopes, normalized `MessageServiceError`, source- and credential-specific error mapping, bounded timeouts |
| `src/lib/message-capabilities.ts` | Claim validation and capability minting for `message_read`, `message_send`, and `message_address` |
| `src/lib/message-recipients.ts` | Server-only username grammar and active/non-banned/non-deleted eligibility predicate (reuses `isUsableIdentity`) |
| `src/lib/app-origin.ts` | Server-only `APP_ORIGIN` parsing and canonicalization for verification links |
| `src/app/messages/labels.ts` | Server-only auth label resolution with Admin badge semantics and reply eligibility |
| `src/lib/message-contract.ts` | Seed-time registration/validation of the message capability contract and its three purposes |

The backend service itself and its schema/API are owned by
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).

## Routes and Access

| Route | Access | Purpose |
|---|---|---|
| `/messages` | Signed in | Inbox list. `?state=archived` shows archived deliveries; only a single string `archived` selects it (`all`, arrays, and unknown values normalize to active). Cursor-paginated with `limit=20`. |
| `/messages/[id]` | Signed in | Delivery detail by **delivery** id: content, sender label + Admin badge, recipient `You`, state, state-transition actions, soft delete, and Reply for eligible user senders. |
| `/messages/outbox` | Signed in | Sent messages list, cursor-paginated with `limit=20`. |
| `/messages/outbox/[id]` | Signed in | Sent message detail by **message** id: content, recipient labels + Admin badges, deliveries, and email-job status. |
| `/messages/new` | Signed in | Point-to-point send form with optional reply prefill (`?to=<username>&subject=…`). |
| `/messages/settings` | Signed in | Display-name form, forwarding address state/actions, and preference toggle. `?verified=1` renders the verified notice. |
| `/messages/settings/confirm` | Signed in | Explicit confirmation page for the emailed link (`?token=…`). |
| `/admin/messages` | Admin (existing layout guard) | Message service stats, dynamic settings, and retention GC. Every Server Action re-checks `isAdmin()`. |

Signed-out visits to `/messages*` show a sign-in prompt and fetch no message
data. Signed-out Server Actions return an authorization error. `/admin/messages`
is protected by the existing admin layout redirect. The signed-out confirm page
specifically instructs the visitor to sign in in another tab and reload the
original link; login redirect behavior is unchanged (there is no `next`
redirect).

## Point-to-Point Sending and Replies

Every signed-in user, including admins, can send one message to exactly one
recipient: themselves or one other active, non-banned, non-deleted auth account
by exact username. There is no multi-recipient control, broadcast control, or
app-side batching in this phase.

- **Recipient resolution:** `/messages/new` resolves the username server-side
  with a 3 s auth lookup and accepts it only when the returned username matches
  the requested one case-insensitively. Unknown, inactive, banned, deleted, or
  mismatched users receive the same generic unavailable message. Self is allowed
  without the eligibility check. Eligibility is best-effort at submit time
  (auth state can change before the message service call).
- **Human-admin sender:** Admin sends use the same `message_send` capability and
  human sender path (`senderKind: "user"`), appear in the admin's outbox, and
  replies arrive in the admin's inbox. No service-token send mode is exposed.
- **Replies:** Reply creates a new message to the original user sender; there
  are no threads or thread metadata. The detail page offers Reply only when the
  sender is an eligible live user account. Service/System senders have no Reply
  link. The link prefills `/messages/new?to=<username>&subject=Re%3A%20<subject>`.
  Only single-string `to`/`subject` query values are honored, and `/messages/new`
  sets `no-referrer` metadata.
- **Validation:** Subject is 1–200 code points and body is 1–65,536 code points.
  The fixed message kind is `demo_note`; the form exposes no `data`,
  `actionUrl`, or `sourceRef` inputs. HTML `maxLength` is only a hint; the
  Server Action validates code points authoritatively.
- **Idempotency:** The server generates an initial UUID for the form and passes
  it to the client leaf. The leaf binds that key to the exact payload (recipient,
  subject, body, forwarding choice): it reuses the key when retrying the same
  payload — including editing and reverting back to the original payload —
  rotates it before submission when the payload differs, rotates it on
  `idempotency_conflict` or `idempotency_expired` (with a resubmit prompt), and
  rotates after success. A replay returns the same message without duplicating
  it.
- **Optional forwarding:** The forwarding checkbox appears only when the user
  has a non-null verified address with forwarding enabled. The Server Action
  re-checks that eligibility before sending and rejects an ineligible request
  with a friendly error. If the address or preference disappears after that
  re-check, the message still sends without creating a forward job (an accepted
  TOCTOU race; only `email_disabled` creates a skipped job, and a race-absent job
  cannot be surfaced in the outbox).
- **After send:** The action revalidates message pages and redirects to
  `/messages/outbox/<messageId>`, where email-job state and skip/failure
  reasons are visible.

## Inbox, Outbox, and Transitions

Inbox and outbox requests always send `limit=20`. Cursor pagination keeps a
bounded navigation stack (maximum 20 entries) in repeated `?cursor=` parameters:
only the top entry is sent to the service, Next slides and drops the oldest at
the cap, Previous pops, and Start over resets. Changing tabs drops cursor
parameters. Invalid or service-rejected cursors show a recoverable message with
a first-page link.

Inbox detail state transitions match the service state machine:

| Current state | Controls |
|---|---|
| Active unread | Mark read, Archive, Delete |
| Active read | Mark unread, Archive, Delete |
| Archived | Mark read, Mark unread, Delete |

There is no "Move to inbox" control; marking read/unread clears archived state.
Soft delete asks for confirmation and redirects to `/messages`. Missing,
soft-deleted, or other-subject deliveries render the same "not found" state.
Opening a detail page never writes.

Outbox detail renders deliverable recipients, delivery states, and email jobs.
Rendered email-job fields are exactly `purpose`, `state`, `attempts`,
`skipReason?`, `lastError?`, `nextAttemptAt?`, `sentAt?`, `createdAt`, and
`updatedAt`. Internal or non-rendered fields — `authSub`, `deliveryId`,
`leasedUntil`, `toAddress`, `verificationUrl`, `claimToken`, `idempotencyKey`,
`requestHash`, sender/recipient principals and auth subjects, address, and
tokens — are never rendered or passed to client leaves. Timestamps render in
deterministic UTC (`YYYY-MM-DD HH:mm UTC`); `actionUrl` is a link only when it
revalidates as absolute `http(s)` without credentials/whitespace/control, and
`data` renders as escaped pretty JSON.

## Display Names, Labels, and Admin Badge

Auth remains the identity and display-name source of truth; the message server
stores no sender-name snapshot.

- **Display-name form:** `/messages/settings` shows the current auth display
  name and edits it via `PATCH /auth/api/v1/me` (`updateOwnProfile`) with a 10 s
  timeout and forwarded `X-Client-IP` (for auth's account-mutation rate limit).
  The trimmed name must be 1–128 UTF-8 bytes, matching auth's limit. Success
  revalidates the message layout so new labels appear on subsequent renders.
- **Label resolution at render:** Message pages resolve unique user `auth_sub`
  values server-side from auth and show current display names. Fallbacks are
  `You` for the viewer (derived without a lookup), `App user` when a lookup
  fails or no name is available, and `Former user` when the account is missing
  or deleted. Internal auth subjects are never displayed.
- **Admin badge:** The local `user_roles` admin role is joined at display time
  and shown only on labels resolved to live auth identities with a display name.
  It is not shown for `Former user`, `App user`, service senders, or the
  viewer's `You` label. Local role changes affect future renders without
  mutating stored messages.
- **Bounded lookups:** All auth label lookups on a page share one 3 s deadline,
  use remaining-time per-call timeouts, and run with concurrency 8; queued
  lookups are skipped after the deadline. Auth outages or per-user lookup
  failures degrade labels instead of failing the page. A local role lookup
  failure omits badges.

## Forwarding Address Settings and Verification

`/messages/settings` shows the current address (`null` or value), verified
flag, forwarding preference, and the display-name form. Server Actions require
sessions and re-check authorization.

- **Setting an address:** The trimmed address is validated (3–254 UTF-8 bytes,
  no whitespace/control characters). The action builds the verification link
  from `APP_ORIGIN` as `${APP_ORIGIN}/messages/settings/confirm` and sends it as
  the address `verificationUrl`. Missing or invalid `APP_ORIGIN` fails before
  calling the service with "Could not build the verification link."
- **`APP_ORIGIN` canonical config:** `APP_ORIGIN` is one absolute `http(s)`
  origin with no credentials, path, query, fragment, whitespace, control chars,
  or list syntax, at most 512 characters. It is canonicalized to
  `URL.origin` (lowercase scheme/host, default port omitted, non-default port
  preserved, optional trailing slash removed). Request headers (`Origin`,
  `X-Forwarded-Proto`, `Host`, request URL) are never consulted. Precedence:
  Compose supplies `https://${DOMAIN}` to the app container; local dev defaults
  to `http://localhost:${PORT}` (shell override only); E2E sets
  `http://127.0.0.1:${E2E_PORT}`.
- **Service allowlist:** `MESSAGE_EMAIL_ALLOWED_ORIGINS` remains the
  service-side authority and must list the app's canonical `APP_ORIGIN` when
  SMTP is enabled (lowercase host, no trailing slash, no explicit default port;
  the service treats an explicit default port as distinct). It is required only
  when SMTP is enabled.
- **Confirmation:** The emailed link opens `/messages/settings/confirm?token=…`
  with `robots: noindex` and `referrer: no-referrer`. The page shows a hidden
  token field and requires an explicit POST ("Confirm email address") so mail
  scanners and prefetches cannot consume the one-time token. The token is the
  sole hidden-input exception in the boundary proof; it is never rendered as
  visible text and never logged by the app. Success redirects to
  `/messages/settings?verified=1` so the token leaves the URL. On
  `invalid_verification` or a mutation timeout, the action re-reads address
  state: a verified address is treated as success and redirects the same way;
  otherwise the generic invalid-link message appears.
- **Resend and cooldown:** Resending hits the service's resend cooldown; a `429`
  shows the `Retry-After` seconds when provided.
- **Removal and preference:** Removing the address asks for confirmation.
  The forwarding preference remains usable with no address and persists after
  address removal; `/messages/new` offers forwarding only while a verified
  address and the preference are both present.
- **SMTP disabled:** With no SMTP configured, address writes return the
  service's `email_disabled` error, mapped to a friendly message.

## Admin Panel

`/admin/messages` renders three sections, each isolated so one service failure
does not blank the others:

- **Statistics:** Uptime, request/rate-limit counters, message/delivery/state
  counts, addresses/preferences/tombstones, and email-job states.
- **Settings:** Fields are driven by the service's settings definitions, not a
  hardcoded key list. Inputs are integers validated server-side with strict
  `/^-?\d+$/` plus each definition's range; the PATCH body is a flat numeric map
  (no `$ACTION_*` fields). Invalid settings show a friendly validation error.
- **Maintenance (GC):** "Run cleanup" prompts for confirmation and calls the
  admin GC endpoint with a 12 s client budget, below the service's 15 s write
  timeout. The response is validated as `{ result }` and renders delivery,
  message, email-job, tombstone, and verification-hash counts. A timeout or
  mid-call transport failure reports that cleanup may have been partially
  applied and asks the user to refresh to check the result.

The admin calls use `MESSAGE_API_TOKEN` server-side only. An admin
service-token 401/403 is reported as rejected app credentials, never as an
expired user session. Email-job retry UI is deferred because the service has no
failed-job listing endpoint.

## Capability and Security Boundary

- **Capabilities:** Every user operation mints only the needed purpose with
  validated claims — `message_read` with `box: "inbox" | "outbox"` (never
  `"both"`), `message_send` with `max_recipients: 1`, and `message_address` with
  `action: "manage"`. No custom TTL is sent; auth applies the registered purpose
  defaults. Capabilities are server-side and never leave the server.
- **No browser secrets:** No capability, `MESSAGE_API_TOKEN`,
  `MESSAGE_SERVICE_URL`, or message-related server env value reaches a browser
  bundle or Client Component. A source-boundary test enforces this and checks
  view-model/prop allowlists; the confirm page's hidden token is the sole
  exception, and reply usernames are prefill-only.
- **Timeouts:** Message reads 3 s; ordinary mutations 10 s; GC 12 s; capability
  minting uses the operation's timeout; auth label/recipient lookups use one
  shared 3 s deadline with concurrency 8; the display-name profile PATCH uses
  10 s. The underlying auth client keeps its 15 s default when no timeout is
  supplied.
- **Error normalization:** `MessageServiceError` carries only source
  (`auth`/`message`/`config`), status, sanitized code, optional retry-after
  seconds, and timeout flag. Auth session-mint 401 means the session is invalid;
  mint 400/403 contract drift is "message service unavailable" rather than a
  sign-in loop; lookup 401/403 does not mean an expired session; profile errors
  map to display-name validation; admin service-token 401/403 maps to rejected
  app credentials. Unavailable/invalid responses degrade the affected page
  section or action with a friendly message.
- **Logging:** Application failure logs contain only the operation and normalized
  source/status/code — never raw response bodies, message content, subjects,
  addresses, names, or tokens.

## Known Limits and Residual Risks

- **Account deletion:** Deleting or removing an auth identity does not remove
  that subject's message rows, address, preferences, or email jobs from
  `message-server`; retention GC handles them under its normal rules only. A
  lifecycle purge would require a message-server hook or admin purge endpoint
  and is out of scope for this phase.
- **Reply username in URL:** Reply prefill puts the recipient username and
  subject in the `/messages/new` query string (browser history/access logs).
  `/messages/new` sets `no-referrer`; the username is not a secret because any
  signed-in user can type one, and the form re-resolves it at submit time. A
  sender rename or username reuse between opening the reply link and sending
  resolves to the current account for that username.
- **Confirm token in URL:** The token travels in the request URL by design of
  emailed links and is not logged by the application. Host/edge access logs must
  keep query strings out of retained logs or redact them (operator host check).
- **Forwarding race:** Forwarding eligibility is re-checked by the Server
  Action; an address/preference change between that check and the message send
  can still send without a forward job and without a skip marker.
- **Deferred backend work:** Multi-recipient/broadcast sends, moderation
  primitives (per-message report/block/admin removal), and threads remain
  deferred backend designs; see `docs/tmp/PROMPTS-message-service-followups.md`
  (local working material). Email-job retry is not exposed until the service
  provides failed-job discovery.

## Local Development and E2E

- **`npm run dev`:** Starts Next.js together with media, auth, and message when
  their `go.mod` files are present (`npm run message:dev` starts only the
  message service; `npm run dev:app` starts only Next.js). The message process
  loads `.env` + `.env.message`; `MESSAGE_API_TOKEN` resolves from the shell,
  then `.env.message`, then the dev default and is shared with the app.
  `MESSAGE_SERVICE_URL` points at loopback and only the shell overrides it.
  `APP_ORIGIN` defaults to `http://localhost:${PORT}` and only the shell
  overrides it (values in `.env`/`.env.app` are ignored). In `all` mode the Go
  services start and are health-waited before Next so the dev-only
  instrumentation contract registration works on a cold build; a health failure
  aborts before Next starts. Without SMTP in `.env.message`, inbox/outbox/send
  work while address writes return the friendly `email_disabled` message.
  `src/instrumentation.ts` registers media and message in independent guarded
  blocks.
- **E2E:** `npm run test:e2e` builds and starts a disposable `message-server`
  and a loopback fake SMTP/HTTP sink under `.cache/e2e`, with a per-run
  `MESSAGE_API_TOKEN`, `APP_ORIGIN=http://127.0.0.1:${E2E_PORT}`, matching
  `MESSAGE_EMAIL_ALLOWED_ORIGINS`, and SMTP first-boot settings that keep send
  rate limits high, resend cooldown short, GC interval disabled, and email
  backlog capped high. The fixture acknowledges `DATA` with `250` (or `552`
  over its size cap), dot-unstuffs, and captures mail for assertions. Ports are
  `E2E_PORT=3100`, `E2E_MEDIA_PORT=3181`, `E2E_AUTH_PORT=3182`,
  `E2E_SPEECH_PORT=3183`, `E2E_MESSAGE_PORT=3184`, `E2E_SMTP_PORT=3185`, and
  `E2E_SMTP_HTTP_PORT=3186`. `e2e/messages.spec.ts` runs serially with retries
  disabled; each test opens a fresh browser context and signs in as needed.
