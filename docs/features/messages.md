# Messages

- **Date:** 2026-12-19
- **Scope:** Signed-in inbox/outbox, point-to-point sends/replies, durable groups and threads with fan-out, optional verified email forwarding, label catalog and admin panels (groups, broadcast, settings, GC) — backed by the shared `message-server` service under capability contract version 2

## Overview

The message UI is a server-first Next.js App Router feature. Server Components
render every read, Server Actions perform every mutation, and small Client
Components own only pending/confirm/input state. The browser never calls
`message-server` directly: there is no Caddy route, no CORS, and no `/message/*`
proxy. The message service owns durable groups, memberships, threads,
fan-out, delivery-filtered history, retention/GC, and the wire contract; the
app owns identity/display-name resolution, roles, label configuration,
eligibility filtering, broadcast operation records, and all UI behavior under
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).

All message data goes through server-only modules:

| Module | Responsibility |
|---|---|
| `src/lib/message-client.ts` | Runtime-guarded client for inbox/outbox/detail/send/address/settings/stats/GC, group/member/group-message, thread/participant/thread-message, conversation sends, fan-out admin list/retry, and outbox pagination; normalized `MessageServiceError`; source- and credential-specific error mapping; bounded timeouts |
| `src/lib/message-capabilities.ts` | Claim validation and capability minting for `message_read`, `message_send`, `message_address`, and `message_group_manage` |
| `src/lib/message-contract.ts` | Seed-time registration/validation of the message capability contract v2 and its four purposes, fail-closed on owned drift |
| `src/lib/message-recipients.ts` | Server-only username grammar, active/non-banned/non-deleted eligibility predicate (reuses `isUsableIdentity`), bounded concurrency/deadline username resolution, dedupe, and group/member/participant resolution helpers; raw auth subs never leave the server |
| `src/lib/message-labels.ts` | Server-only `site_config.message_labels` catalog and `message_group_max_non_admin_members` validation/defaults, group/thread label policy helpers, reserved `bc-` prefix rejection |
| `src/lib/message-groups.ts` | Server-only group policy/create/visibility/cap helpers, runtime limit reads, send budgets, broadcast label derivation/validation and metadata checks |
| `src/lib/message-broadcasts.ts` | Server-only bounded `site_config.message_broadcasts` record store and one-shot broadcast state machine helpers; no schema migration |
| `src/lib/app-origin.ts` | Server-only `APP_ORIGIN` parsing and canonicalization for verification links |
| `src/app/messages/labels.ts` | Server-only auth label resolution with Admin badge semantics and reply eligibility |
| `src/app/messages/format.ts`, `pagination.ts`, `error-message.ts` | Display-allowlisted view models, opaque cursor stacks, and friendly error mapping for direct, group, thread, fan-out, and broadcast surfaces |

## Routes and Access

| Route | Access | Purpose |
|---|---|---|
| `/messages` | Signed in | Inbox list. `?state=archived` shows archived deliveries; only a single string `archived` selects it (`all`, arrays, and unknown values normalize to active). Cursor-paginated with `limit=20`. |
| `/messages/[id]` | Signed in | Delivery detail by **delivery** id: content, sender label + Admin badge, recipient `You`, state, state-transition actions, soft delete, Reply for eligible user senders, group/thread links resolved server-side, and Start-thread form when the message has no thread. |
| `/messages/groups` | Signed in | Durable group list (admin sees `all`, others `member`), cursor-paginated, plus a create-group form for labels allowed by the account's create policy. |
| `/messages/groups/[id]` | Signed in | Group metadata, visibility-filtered member directory with pagination, owner/admin member management and group settings, delivery-filtered group messages, and group-send form (optional thread label). Deleted groups stay readable with writes disabled. |
| `/messages/threads/[id]` | Signed in | Group or standalone thread: metadata, oldest-first delivery-filtered message list with visible/hidden parent context, standalone participant list, and reply form (all participants/members or specific members). `?replyTo=` is accepted only when the target message is visible on the current page. |
| `/messages/outbox` | Signed in | Sent messages list, cursor-paginated with `limit=20`. |
| `/messages/outbox/[id]` | Signed in | Sent message detail by **message** id: content, group/thread metadata, fan-out progress and error/attempt state, admin retry for failed fan-out, paginated deliveries and email-job status, counts, and summaries when present. |
| `/messages/new` | Signed in | Direct point-to-point send form with optional reply prefill (`?to=<username>&subject=…`). |
| `/messages/settings` | Signed in | Display-name form, forwarding address state/actions, and preference toggle. `?verified=1` renders the verified notice. |
| `/messages/settings/confirm` | Signed in | Explicit confirmation page for the emailed link (`?token=…`). |
| `/admin/messages` | Admin (existing layout guard) | Message stats, dynamic 34-field settings form, label catalog/non-admin cap editor, and retention GC. Every Server Action re-checks `isAdmin()`. |
| `/admin/messages/groups` | Admin | All durable groups (including soft-deleted) with pagination and the failed fan-out job discovery/retry list. |
| `/admin/messages/broadcast` | Admin | Durable one-shot all-active broadcast records: start, resumable bounded scanning, terminal/no-recipient/abandoned states, group/message links, and history. |

Signed-out visits to `/messages*` show a sign-in prompt and fetch no message
data. Signed-out Server Actions return an authorization error. `/admin/messages*`
is protected by the existing admin layout redirect. The signed-out confirm page
specifically instructs the visitor to sign in in another tab and reload the
original link; login redirect behavior is unchanged (there is no `next`
redirect).

## Direct Point-to-Point Sending and Replies

Every signed-in user, including admins, can send one direct message to exactly
one recipient: themselves or one other active, non-banned, non-deleted auth
account by exact username. The direct form has one recipient field; group and
broadcast sending live on their dedicated routes.

- **Recipient resolution:** Direct send resolves the username server-side with
  a 3 s auth lookup and accepts it only when the returned username matches the
  requested one case-insensitively. Unknown, inactive, banned, deleted, or
  mismatched users receive the same generic unavailable message. Self is
  allowed without the eligibility check. Eligibility is best-effort at submit
  time (auth state can change before the message service call).
- **Human-admin sender:** Admin sends use the same `message_send` capability
  and human sender path (`senderKind: "user"`), appear in the admin's outbox,
  and replies arrive in the admin's inbox. No service-token send mode is exposed
  in the UI.
- **Replies:** Reply creates a new direct message to the original user sender.
  The detail page offers Reply only when the sender is an eligible live user
  account. Service/System senders have no Reply link. The link prefills
  `/messages/new?to=<username>&subject=Re%3A%20<subject>`. Only single-string
  `to`/`subject` query values are honored, and `/messages/new` sets
  `no-referrer` metadata. Durable group/thread replies are described below.
- **Validation:** Subject is 1–200 code points and body is 1–65,536 code points.
  The fixed message kind is `demo_note`; the form exposes no `data`,
  `actionUrl`, or `sourceRef` inputs. HTML `maxLength` is only a hint; the
  Server Action validates code points authoritatively.
- **Idempotency:** The server generates an initial UUID for the form and passes
  it to the client leaf. The leaf binds that key to the exact payload
  (recipient, subject, body, forwarding choice): it reuses the key when retrying
  the same payload — including editing and reverting back to the original
  payload — rotates it before submission when the payload differs, rotates it on
  `idempotency_conflict` or `idempotency_expired` (with a resubmit prompt), and
  rotates after success. Group/thread forms bind the equivalent payloads
  (thread label/audience/selected recipients included) the same way.
- **Optional forwarding:** The forwarding checkbox appears only when the user
  has a non-null verified address with forwarding enabled. The Server Action
  re-checks that eligibility before sending and rejects an ineligible request
  with a friendly error. If the address or preference disappears after that
  re-check, the message still sends without creating a forward job (an accepted
  TOCTOU race; only `email_disabled` creates a skipped job, and a race-absent job
  cannot be surfaced in the outbox). Group/thread sends honor the label's
  `defaultForwardToEmail` default only when the same eligibility check passes.
- **After send:** The direct/conversation action revalidates message pages and
  the direct action redirects to `/messages/outbox/<messageId>`, where email-job
  state and skip/failure reasons are visible. Conversation send responses omit
  deliveries; fan-out progress and deliveries appear in the outbox detail.

## Durable Groups

Groups, memberships, labels, and message history are durable service data
(contract v2 / schema v1). The app configures **labels**, while the service
owns the rows and policy checks.

- **Label catalog (`site_config.message_labels`):** Defaults are the `general`
  room (`postPolicy: members`, `memberVisibility: members`, `createPolicy:
  users`) and `announcements` list (`postPolicy: owners`, `createPolicy: admin`,
  `memberVisibility: members`), plus a `general` thread label. Admins edit the
  bounded JSON catalog (at most 50 group and 50 thread labels): label token
  `^[a-z][a-z0-9._-]{0,63}$`, display name 1–80 bytes, kind `list`/`room`,
  post policy `members`/`owners`, member visibility `members`/`owners`,
  create policy `admin`/`users`, boolean `defaultForwardToEmail`, and optional
  `memberLimit` 1–1,000,000. Duplicate labels and any label using the reserved
  `bc-` broadcast prefix are rejected; malformed stored JSON falls back safely
  to defaults.
- **Non-admin cap (`site_config.message_group_max_non_admin_members`):** Integer
  1–1,000, default 20. It bounds non-admin group member limits and non-admin
  group-management grants; admins use the service runtime
  `max_group_members` cap. Non-admin creation also requires a label whose
  `createPolicy` is `users`; admins may create any configured label.
- **Create and list:** Group creation sends the label's configured kind, post
  policy, member visibility, and the chosen member limit after validation; the
  creator becomes owner. The service is create-or-get per `(source_app, label)`;
  subsequent creates with changed mutable policy/limit do not rewrite the
  existing group. Labels stay reserved while a group is soft-deleted and become
  reusable only after GC hard-purges the empty group.
- **Membership:** Owners/admins add or remove usernames in bounded batches and
  update roles (`member`/`owner`). Usernames are resolved server-side to auth
  subjects: adds require eligible live users, while removals and role updates
  also resolve inactive, banned, or soft-deleted members so stale memberships
  can be cleaned up. The service atomically applies batches, keeps membership
  intervals/version snapshots, and enforces last-owner/limit/role precedence.
  Member directory visibility follows `memberVisibility`:
  `members` shows the directory to active members, `owners` hides it from
  non-owner members (admins and owners always see it); the UI omits the
  directory request entirely when hidden.
- **Posting and visibility:** `postPolicy: members` lets active members post;
  `owners` limits posting to owners. Managing groups/members uses the app admin
  role (admins manage through the service `all` grant), but posting and thread
  replies always require an active membership and, under `owners`, the owner
  role; a non-member admin cannot post. Group message history is
  delivery-filtered: a message is visible to its sender/group members with a
  live delivery (or creator), never as an unfiltered group-wide dump. New
  members do not see old history.
- **Sending and fan-out:** A group send creates one immutable logical message
  row and one durable fan-out job that snapshots the group membership version.
  The worker drains bounded batches (with lease/CAS/reclaim, retry/backoff, and
  backlog admission), and the outbox detail shows progress, counts, attempts,
  errors, and paginated deliveries/jobs. Group send is capped by the effective
  send budget (`min` of capability claim and runtime caps) and runtime
  `max_group_recipients`; synchronous explicit-recipient conversation sends
  are also bounded by `max_sync_recipients`. Soft-deleting a group preserves
  history reads and lets an active fan-out complete; writes are disabled.
- **Forwarding:** Group/thread sends request `forwardToEmail` only when the
  signed-in user has a verified address with forwarding enabled; the label's
  default only pre-checks the form when eligible. Forwarded email includes
  bounded, cycle-safe RFC 5322 `Message-ID`/`In-Reply-To`/`References` headers
  for conversation context; unthreaded and verification mail remain unchanged.

## Threads and Conversation Sends

- **Thread creation:** From an inbox/outbox message detail without a thread, a
  sender can start a thread using any configured thread label (or no label).
  The first reply is a conversation message; for group-root messages the thread
  is group-bound, and for direct/service-root messages it becomes a standalone
  arbitrary thread. Root attachment is transactional and enforces one root
  thread per message (`thread_exists` maps to an existing thread link when
  discoverable). Root/thread reads remain delivery-filtered.
- **Thread reply:** A thread page shows messages oldest-first with visible
  parent references (or "In reply to an earlier message" when the parent is
  hidden from the viewer). Replies can go to everyone (group membership snapshot
  with async fan-out, or standalone participants synchronously) or to a
  **specific member subset**. The picker offers server-resolved candidates
  from the loaded directory page (up to 200 entries, viewer excluded) and also
  accepts exact usernames not listed, resolved server-side; for group threads
  selected recipients must be active group members, while for standalone
  threads explicit recipients are live auth users (existing or new participants,
  added within the participant bound). Only sender and selected recipients ever
  see that private reply, including in thread, group, and inbox reads (admins
  do not bypass delivery filtering). The service hides non-member/
  non-participant threads as not found, rejects hidden-parent `replyTo`
  references, and enforces participant/recipient bounds.
- **Standalone participants:** Standalone threads expose a paginated
  participant directory (`participantsCursor`) and seed participants from the
  root sender/deliveries plus the creator. The page lists participants only to
  members/participants under the read access matrix; reply candidates exclude
  the viewer, and standalone reply eligibility is checked across all bounded
  participant pages rather than only the displayed directory page.
- **Responses and errors:** Conversation responses return the logical message,
  thread, `idempotentReplay`, and optional fan-out summary, never delivery
  rows. Idempotency lookup runs before mutable group/thread checks, so replays
  after group soft-delete/member removal/thread success return the original
  result; `thread_exists`, `recipient_not_member`, `group_post_forbidden`,
  `group_directory_forbidden`, `group_label_taken`, `group_owner_required`,
  `group_member_limit`, `recipient_limit`, `no_recipients`,
  `thread_participant_limit`, `fanout_not_retryable`, and
  `fanout_backlog_full` map to friendly page/action messages.

## Inbox, Outbox, and Transitions

Inbox and outbox lists always send `limit=20`. Cursor pagination keeps a
bounded navigation stack (maximum 20 entries) in repeated `?cursor=` parameters:
only the top entry is sent to the service, Next slides and drops the oldest at
the cap, Previous pops, and Start over resets. Changing tabs drops cursor
parameters. Invalid or service-rejected cursors show a recoverable message with
a first-page link. Group lists and group/thread message lists use bounded opaque
cursors; member/participant lists use dedicated `membersCursor`/
`participantsCursor` query keys; malformed cursors render invalid-link recovery.

Inbox detail state transitions match the service state machine:

| Current state | Controls |
|---|---|
| Active unread | Mark read, Archive, Delete |
| Active read | Mark unread, Archive, Delete |
| Archived | Mark read, Mark unread, Delete |

There is no "Move to inbox" control; marking read/unread clears archived state.
Soft delete asks for confirmation and redirects to `/messages`. Missing,
soft-deleted, or other-subject deliveries render the same "not found" state.
Opening a detail page never writes. Group and thread metadata failures degrade
to safe labels without failing the detail page; `?threadExists=1` shows the
existing-thread notice.

Outbox detail renders group/thread metadata, fan-out progress (`state`,
membership version, target/delivered counts, recipient limit, attempts, last
error, failed-at), paginated deliveries and email jobs (default page limit 100
with `deliveriesCursor`/`emailJobsCursor`, `HasMore` links, and Start over),
and delivery/email-job summaries only when the service returns them (summaries
are omitted above 10k rows while O(1) fan-out counters remain). Failed fan-out
shows an admin-only retry button inside the failed-retention window; non-admins
see that an admin can retry. Rendered email-job fields are exactly `purpose`,
`state`, `attempts`, `skipReason?`, `lastError?`, `nextAttemptAt?`, `sentAt?`,
`createdAt`, and `updatedAt`. Internal or non-rendered fields — `authSub`,
`deliveryId`, `leasedUntil`, `toAddress`, `verificationUrl`, `claimToken`,
`idempotencyKey`, `requestHash`, sender/recipient principals and auth subjects,
address, capability tokens, service tokens, and broadcast record internals — are
never rendered or passed to client leaves. Timestamps render in deterministic
UTC (`YYYY-MM-DD HH:mm UTC`); `actionUrl` is a link only when it revalidates as
absolute `http(s)` without credentials/whitespace/control, and `data` renders
as escaped pretty JSON.

## Display Names, Labels, and Admin Badge

Auth remains the identity and display-name source of truth; the message server
stores no sender-name snapshot.

- **Display-name form:** `/messages/settings` shows the current auth display
  name and edits it via `PATCH /auth/api/v1/me` (`updateOwnProfile`) with a 10 s
  timeout and forwarded `X-Client-IP` (for auth's account-mutation rate limit).
  The trimmed name must be 1–128 UTF-8 bytes, matching auth's limit. Success
  revalidates the message layout so new labels appear on subsequent renders.
- **Label resolution at render:** Message, group, member, participant, and
  outbox pages resolve unique user `auth_sub` values server-side from auth and
  show current display names. Fallbacks are `You` for the viewer (derived
  without a lookup), `App user` when a lookup fails or no name is available, and
  `Former user` when the account is missing or deleted. Internal auth subjects
  are never displayed or passed in props; usernames are shown only as
  directory/reply-candidate hints where needed.
- **Configured labels:** Group and thread labels resolve through the app label
  catalog to their display names (`resolveGroupLabelView`/
  `resolveThreadLabelView`). Reserved `bc-` broadcast groups render as
  "Admin broadcast"; unknown/reserved thread labels fall back to
  "Uncategorized thread" (or raw thread label when safe), and unknown group
  labels fall back to the token. Raw catalog/broadcast internals stay
  server-side.
- **Admin badge:** The local `user_roles` admin role is joined at display time
  and shown only on labels resolved to live auth identities with a display name.
  It is not shown for `Former user`, `App user`, service senders, or the
  viewer's `You` label. Local role changes affect future renders without
  mutating stored messages.
- **Bounded lookups:** All auth label/recipient lookups on a page share one 3 s
  deadline, use remaining-time per-call timeouts, and run with concurrency 8;
  queued lookups are skipped after the deadline. Auth outages or per-user
  lookup failures degrade labels/actions instead of failing the page. A local
  role lookup failure omits badges. Username resolution dedupes and rejects
  malformed/duplicate/ineligible entries; broadcast scans use bounded auth
  pages (`listUsers`) and fail the window cleanly on errors.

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
  address removal; sends offer forwarding only while a verified address and the
  preference are both present.
- **SMTP disabled:** With no SMTP configured, address writes return the
  service's `email_disabled` error, mapped to a friendly message.

## Admin Panel

`/admin/messages` renders isolated sections so one service failure does not
blank the others:

- **Statistics:** Uptime, request/rate-limit counters, message/delivery/state
  counts, addresses/preferences/tombstones, and email-job states.
- **Settings:** Fields are driven by the service's 34 setting definitions, not
  a hardcoded key list (15 new group/fan-out/retention/rate-limit keys joined
  the original 19). Inputs are integers validated server-side with strict
  `/^-?\d+$/` plus each definition's range; the PATCH body is a flat numeric map
  (no `$ACTION_*` fields). Invalid settings show a friendly validation error.
- **Label catalog:** Edits the bounded `message_labels` JSON and
  `message_group_max_non_admin_members` cap through Server Actions that re-check
  `isAdmin()` and validate reserved prefixes, duplicates, field bounds, and
  cap 1–1,000; both keys are validated before one transactional write and
  validation errors are shown inline.
- **Maintenance (GC):** "Run cleanup" prompts for confirmation and calls the
  admin GC endpoint with a 12 s client budget, below the service's 15 s write
  timeout. The response is validated as `{ result }` and renders delivery,
  message, email-job, tombstone, and verification-hash counts. A timeout or
  mid-call transport failure reports that cleanup may have been partially
  applied and asks the user to refresh to check the result.
- **Group management (`/admin/messages/groups`):** Lists all groups including
  soft-deleted metadata (`scope: all`, cursor-paginated) and failed fan-out
  jobs (`state: failed`, paginated with admin retry). Retry is available only
  inside the failed-retention window; invalid cursors and service errors
  degrade per section.
- **All-active broadcast (`/admin/messages/broadcast`):** Starts a durable
  record in server-only `site_config.message_broadcasts` (bounded latest 50
  within 90 days) with a reserved `bc-<32hex>` label, owner-only
  `postPolicy`/`memberVisibility` list group, and URL record id. "Scan next
  window" ingests bounded auth pages fully before advancing the saved offset,
  adds eligible active/non-banned/non-deleted users in idempotent membership
  batches, excludes the sender, and only sends one logical message after a
  complete window and membership-count verification; a change in the auth user
  count between or within windows stops the record safely instead of risking
  skipped accounts. Zero eligible users mark `no_recipients` without sending.
  Status/reason/eligible count/offset/group/
  message links render in the current record; scanning offers advance/abandon,
  while terminal states (`sent`, `no_recipients`, `stopped`, `abandoned`)
  never resend. Abandon best-effort soft-deletes the group; errors either mark
  the record stopped or keep it resumable as appropriate. A missing/invalid
  `?broadcast=` shows a safe notice, and history lists recent records without
  record internals or raw auth subjects.

The admin calls use `MESSAGE_API_TOKEN` server-side only. An admin
service-token 401/403 is reported as rejected app credentials, never as an
expired user session.

## Capability and Security Boundary

- **Contract version 2 (four purposes):** Seed registration requires and
  fail-closed validates all four message purposes:
  - `message_read` — required `box` in `inbox|outbox|both|none`, optional
    `group_scope` in `member|all`; TTL 600/3600; 6,000 mints/min.
  - `message_send` — required `max_recipients` integer 1–1,000,000; TTL
    900/3600; 600 mints/min.
  - `message_address` — exact existing `action: "manage"`; TTL 600/3600; 600
    mints/min.
  - `message_group_manage` — required `scope` in `owned|all` and
    `max_members` integer 1–1,000,000; TTL 900/3600; 600 mints/min.
- **Minting:** Every user operation mints only the needed purpose with
  validated claims; no custom TTL is sent (auth applies registered defaults).
  Direct inbox/outbox reads mint `message_read` with `box: "inbox"` or
  `"outbox"` (never `"both"`). Group/thread reads mint `message_read` with
  `box: "none"` and `group_scope: "member"` for non-admins or `"all"` for admins.
  Direct sends mint `message_send` with the default `max_recipients: 1`;
  group/thread sends mint `max_recipients` from the runtime group recipient
  budget (clamped 1–1,000,000) and the service enforces the unified
  claim/runtime/sync/admission precedence. Group create/update/delete,
  membership batches, roles, and broadcast group operations mint
  `message_group_manage` with `scope: "owned"` and the non-admin cap for
  non-admins, or `scope: "all"` and runtime `max_group_members` for admins.
  Address operations mint `message_address` with `action: "manage"`.
  Capabilities are server-side and never leave the server.
- **No browser secrets:** No capability, `MESSAGE_API_TOKEN`,
  `MESSAGE_SERVICE_URL`, other message server env value, raw auth `authSub`,
  email address, broadcast record internals, or full server-side view model
  object reaches a browser bundle or Client Component. A source-boundary test
  enforces module isolation and prop/view-model allowlists for direct, group,
  thread, fan-out, and broadcast surfaces; the confirm page's hidden token is
  the sole input-token exception, and reply usernames are prefill-only.
- **Error normalization:** `MessageServiceError` carries only source
  (`auth`/`message`/`config`), status, sanitized code, optional retry-after
  seconds, and timeout flag. Auth session-mint 401 means the session is invalid;
  mint 400/403 contract drift is "message service unavailable" rather than a
  sign-in loop; lookup 401/403 does not mean an expired session; profile errors
  map to display-name validation; admin service-token 401/403 maps to rejected
  app credentials; group/thread/errors map to friendly page/action messages
  (including `thread_exists`, visibility/post-policy denials, recipient limits,
  `fanout_backlog_full`, and failed fan-out retry errors). Unavailable/invalid
  responses degrade the affected page section or action with a friendly
  message.
- **Timeouts:** Message reads 3 s; ordinary mutations 10 s; GC 12 s; capability
  minting uses the operation's timeout; auth label/recipient lookups use one
  shared 3 s deadline with concurrency 8; the display-name profile PATCH uses
  10 s. The underlying auth client keeps its 15 s default when no timeout is
  supplied.
- **Logging:** Application failure logs contain only the operation and normalized
  source/status/code — never raw response bodies, message content, subjects,
  addresses, names, or tokens.

### Stored-purpose rollout and rollback (operator)

The seed never rewrites stored auth purpose definitions. A fresh auth database
receives all four v2 purposes automatically. On an existing auth database the
seed remains fail-closed on owned drift until the operator updates the stored
`message_read` and `message_send` definitions via the auth management API
(`PUT /auth/api/v1/admin/capability-purposes/{name}` with `AUTH_API_TOKEN`) to
the v2 claim schemas above; the seed then creates the absent
`message_group_manage` purpose. A fresh pre-release auth data reset is the
alternative. Existing direct claim values (`box: inbox|outbox|both`,
`max_recipients: 1..100`) remain valid under the v2 schemas until their
short TTL expires; old app builds reject contract v2 fail-closed, so deploy
service, app, and seed together. Rollback restores the two version-1 purpose
definitions with the same auth-admin PUT before restarting the old
service/app (or resets pre-release auth data); `message_group_manage` is
additive and may remain or be removed. No message database migration is
involved. Exact definitions and procedure:
[`web-deploy-env/docs/message-server.md#stored-purpose-rollout-contract-v2`](../../web-deploy-env/docs/message-server.md#stored-purpose-rollout-contract-v2).

## Data, Schema, and Retention

- **Message service schema:** Fresh-data-only version 1 with the exact 12-table
  set (`messages`, `deliveries`, `email_jobs`, `email_addresses`,
  `email_preferences`, `idempotency_tombstones`, `settings`, `groups`,
  `group_memberships`, `threads`, `thread_members`, `fanout_jobs`). Startup
  validates the exact table/column/type/constraint/FK/index shape and refuses
  legacy or mutated databases without writing. Back up or wipe
  `HOST_MESSAGE_DATA_DIR` when changing schema across revisions; there is no
  runtime migration or compatibility shim. Exact schema, GC, backup, and
  failure rules are owned by
  [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).
- **Settings:** 34 runtime settings seeded on first boot from `.env.message`
  (existing 19 plus group member/recipient/batch/sync limits, fan-out batch/
  attempt/backoff/failed-retention/backlog admission limits, membership
  retention, and group manage/send rate limits); SQLite settings are
  authoritative after first boot. Admin updates go through the existing
  settings API/UI, and the app records the definitions dynamically.
- **App-owned state:** `site_config` stores `message_labels`,
  `message_group_max_non_admin_members`, and server-only `message_broadcasts`
  records; no app-owned schema change or migration is introduced. Broadcast
  records are bounded operational state (latest 50 within 90 days, corrupt or
  oversized reads treated as empty) and may be cleared with new-broadcast
  guidance; message backups restore them with the rest of the app database.
- **GC and retention:** Soft-deleted deliveries, max-age deliveries, terminal
  email jobs, tombstones, removed membership intervals, empty threads, and
  empty deleted groups are purged by GC under service rules; fan-out jobs and
  their needed membership snapshots stay exempt while pending/sending, and
  failed fan-out retains deliveries/jobs for retry inside
  `fanout_failed_retention_days` before purging/tombstoning (including
  zero-delivery failures). Pending/sending email jobs are never purged.
- **Host verification:** Deployment-purpose schema update/rollback, fresh/
  malformed message-schema startup gates, group/thread/broadcast/fan-out
  flows, backup/restore, and edge 404/no-CORS checks are operator-run host
  checks documented in
  [`web-deploy-env/docs/message-server.md#host-verification`](../../web-deploy-env/docs/message-server.md#host-verification)
  and the implementation plan; their status remains **Operator — pending**
  until the operator runs and records them.

## Known Limits and Residual Risks

- **Account deletion:** Deleting or removing an auth identity does not remove
  that subject's message rows, addresses, preferences, group memberships, or
  email jobs from `message-server`; retention GC handles them under its normal
  rules only. A lifecycle purge would require a message-server hook or admin
  purge endpoint and is out of scope for this phase.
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
- **Scan-time eligibility:** Group/broadcast membership additions and
  fan-out snapshots capture eligibility at scan/add/send time; there is no
  continuous moderation sync into forward-only groups. Broadcast recipients
  therefore reflect eligible accounts at scan time, and removing an account
  afterwards does not rewrite existing groups/deliveries.
- **Content and audience lock:** Each send stores one immutable logical
  message and its audience policy (direct recipient, group snapshot version, or
  explicit subset) at send time; later group membership/policy changes do not
  rewrite existing messages or deliveries. New group members see no old
  history, and a private reply cannot be read through a shared group/thread
  view by non-recipients.
- **Hidden parent context:** A recipient who receives a reply without the
  original parent delivery may see "In reply to an earlier message"; private
  reply content itself remains delivery-filtered.
- **Shared forwarded Message-ID:** Forwarded copies of one logical conversation
  message share its list-style Message-ID with bounded thread headers; this is
  deliberate for mailing-list/thread continuity, and headers are validated
  size/depth/cycle/injection-safely.
- **Failed-retention limit:** Admin fan-out retry is available only inside the
  failed-retention window; after expiry GC purges remainder and tombstones the
  send key. Retry does not resurrect purged deliveries.
- **Broadcast scanning bounds:** Broadcast scans are bounded per window and
  resumable from the durable record; a stopped record never rescans or
  resends, and starting again requires a new broadcast record id.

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
  instrumentation contract registration works on a cold build (message contract
  v2 with four purposes); a health failure aborts before Next starts. Without
  SMTP in `.env.message`, inbox/outbox/send/groups/threads work while address
  writes return the friendly `email_disabled` message. `src/instrumentation.ts`
  registers media and message in independent guarded blocks. Local dev uses a
  fresh message data directory; switching schema requires wiping/restoring
  `data/message`.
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
  disabled; each test opens a fresh browser context and signs in as needed. It
  covers signed-out/guest gates, direct labels/reply/display-name updates,
  inbox/outbox pagination, forwarding address verification/cooldown/removal,
  admin settings (34 fields), label catalog validation/reserved prefixes,
  member-visibility and list/room group lifecycle, membership batches, soft
  delete readability, group send/outbox fan-out/pagination, group/standalone
  thread privacy/participants, durable broadcast resume/terminal/recipient
  restrictions, phone-width layout, and live status/accessibility regressions.
  E2E runs on fresh auth/message data, so the seed sees contract v2 directly.
