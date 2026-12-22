# Messages

- **Date:** 2026-12-19
- **Scope:** Signed-in inbox/outbox, point-to-point sends/replies, durable groups and threads with fan-out, optional verified email forwarding, label catalog and admin panels (groups, broadcast, settings, GC) — backed by the shared `message-server` service

## Overview

The message UI is a server-first Next.js App Router feature. Server Components
render every read, Server Actions perform every mutation, and small Client
Components own only pending/confirm/input state. The browser never calls
`message-server` directly: there is no Caddy route, no CORS, and no `/message/*`
proxy. The message service owns durable groups, memberships, threads,
send-time audiences, fan-out, delivery-filtered history, retention/GC, and the
wire contract; the app owns identity/display-name resolution, roles, label
configuration, eligibility filtering, broadcast operation records, and all UI
behavior. Service schema, settings, cursor format, GC rules, and host
verification are owned by
[`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md).

All message data goes through server-only modules:

| Module | Responsibility |
|---|---|
| `src/lib/message-client.ts` | Runtime-guarded client for inbox/outbox/detail/send/address/settings/stats/GC, group/member/group-message, thread/participant/thread-message, distinct immediate/group-snapshot/selected-subset/staged-audience sends, audience metadata/entries/seal/delete, fan-out admin list/retry, and outbox pagination; normalized `MessageServiceError`; source- and credential-specific error mapping; bounded timeouts |
| `src/lib/message-capabilities.ts` | Claim validation and capability minting for `message_read`, `message_send`, `message_address`, and `message_group_manage` |
| `src/lib/message-contract.ts` | Seed-time registration/validation of the message capability contract and its four purposes (version 1), fail-closed on owned drift |
| `src/lib/message-recipients.ts` | Server-only username grammar, active/non-banned/non-deleted eligibility predicate (reuses `isUsableIdentity`), bounded concurrency/deadline username resolution, dedupe, and group/member/participant resolution helpers; raw auth subs never leave the server |
| `src/lib/message-labels.ts` | Server-only `site_config.message_labels` catalog and `message_group_max_non_admin_members` validation/defaults, group/thread label grammar/policy helpers (no broadcast label reservation) |
| `src/lib/message-groups.ts` | Server-only group policy/create/visibility/cap helpers, runtime limit reads, and send budgets (`groupSendBudget`) |
| `src/lib/message-audiences.ts` | Server-only staged explicit-audience wrappers (every call minted with `groupSendBudget(limits)` and owner-scoped by the admin auth sub), owner-filtered terminal cleanup sweep, GET/DELETE reconciliation, and transient/structured error classification |
| `src/lib/message-broadcasts.ts` | Server-only bounded `site_config.message_broadcasts` record store and one-shot broadcast state machine helpers (server-counted `entryCount`, `audienceId`, initiator `excludeAuthSub` as both scan exclusion and record owner; no group/label); no schema migration |
| `src/lib/app-origin.ts` | Server-only `PUBLIC_ORIGIN` parsing and canonicalization for verification links |
| `src/app/messages/labels.ts` | Server-only auth label resolution with Admin badge semantics and reply eligibility |
| `src/app/messages/format.ts`, `pagination.ts`, `error-message.ts` | Display-allowlisted view models, opaque cursor stacks, and friendly error mapping for direct, group, thread, fan-out, and broadcast surfaces |

## Routes and Access

| Route | Access | Purpose |
|---|---|---|
| `/messages` | Signed in | Inbox list. `?state=archived` shows archived deliveries; only a single string `archived` selects it (`all`, arrays, and unknown values normalize to active). Cursor-paginated with `limit=20`. |
| `/messages/[id]` | Signed in | Delivery detail by **delivery** id: content, sender label + Admin badge, recipient `You`, state, state-transition actions, soft delete, Reply for eligible user senders, group/thread links resolved server-side, and Start-thread form when the message has no thread. |
| `/messages/groups` | Signed in | Durable group list (admin sees `all`, others `member`), cursor-paginated, plus a create-group form for labels allowed by the account's create policy. |
| `/messages/groups/[id]` | Signed in | Group metadata, visibility-filtered member directory with pagination, owner/admin member management and group settings, delivery-filtered group messages, and group-send form (optional thread label; always group snapshot). Deleted groups stay readable with writes disabled. |
| `/messages/threads/[id]` | Signed in | Group or standalone thread: metadata, oldest-first delivery-filtered message list with visible/hidden parent context, standalone participant list, and reply form with distinct “Reply to group” / “Reply to selected members (this message only)” (group threads) versus “Reply to thread participants” / “Add participants” (standalone). `?replyTo=` is accepted only when the target message is visible on the current page. |
| `/messages/outbox` | Signed in | Sent messages list, cursor-paginated with `limit=20`. |
| `/messages/outbox/[id]` | Signed in | Sent message detail by **message** id: content, group/thread metadata, fan-out progress and error/attempt state, admin retry for failed fan-out, paginated deliveries and email-job status, counts, and summaries when present. |
| `/messages/new` | Signed in | Direct point-to-point send form with optional reply prefill (`?to=<username>&subject=…`). |
| `/messages/settings` | Signed in | Display-name form, forwarding address state/actions, and preference toggle. `?verified=1` renders the verified notice. |
| `/messages/settings/confirm` | Signed in | Explicit confirmation page for the emailed link (`?token=…`). |
| `/admin/messages` | Admin (existing layout guard) | Message stats, dynamic service-driven settings form, label catalog/non-admin cap editor, and retention GC (including unreferenced audience purges). Every Server Action re-checks `isAdmin()`. |
| `/admin/messages/groups` | Admin | All durable groups (including soft-deleted) with pagination and the failed fan-out job discovery/retry list (audience kind and group link only when present). |
| `/admin/messages/broadcast` | Admin | Durable one-shot all-active broadcast records over staged explicit audiences: owner-only cleanup sweep, start/create-or-get, resumable bounded auth scanning, seal/send/idempotent replay, recovery/reconciliation, terminal/no-recipient/abandoned states, and history. Another admin views a record read-only. No group or `bc-` label is created. |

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
  `actionUrl`, or `sourceRef` inputs. The Server Action validates code points
  authoritatively.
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
(schema v1). The app configures **labels**, while the service
owns the rows and policy checks.

- **Label catalog (`site_config.message_labels`):** Defaults are the `general`
  room (`postPolicy: members`, `memberVisibility: members`, `createPolicy:
  users`) and `announcements` list (`postPolicy: owners`, `createPolicy: admin`,
  `memberVisibility: members`), plus a `general` thread label. Admins edit the
  bounded JSON catalog (at most 50 group and 50 thread labels): label token
  `^[a-z][a-z0-9._-]{0,63}$`, display name 1–80 bytes, kind `list`/`room`,
  post policy `members`/`owners`, member visibility `members`/`owners`,
  create policy `admin`/`users`, boolean `defaultForwardToEmail`, and optional
  `memberLimit` 1–1,000,000. Duplicate labels are rejected; ordinary tokens
  including `bc-*` are simply labels (no broadcast namespace is reserved), and
  malformed stored JSON falls back safely to defaults.
- **Non-admin cap (`site_config.message_group_max_non_admin_members`):** Integer
  1–1,000, default 20. It bounds non-admin group member limits and non-admin
  group-management grants; admins use the service runtime
  `max_group_members` cap. Non-admin creation also requires a label whose
  `createPolicy` is `users`; admins may create any configured label.
- **Create and list:** Group creation is a durable roster operation, not a
  send or an audience. It sends the label's configured kind, post policy, member
  visibility, and the chosen member limit after validation; the creator becomes
  owner. The service is create-or-get per `(source_app, label)` with
  natural-key semantics: existing manageable matching-kind groups return
  `created:false` with stored metadata and ignore requested mutable
  policy/limit values; deleted, kind-mismatched, or unauthorized label matches
  return `group_label_taken`. Creation carries no initial member list, and
  creation/membership batches are separate, so a group with only its owner is
  valid while batches continue. Labels stay reserved while a group is
  soft-deleted and become reusable only after GC hard-purges the empty group
  (which also requires no referencing messages, threads, fan-out jobs, or
  audiences; audience/message retention and the 90-day broadcast record window
  extend the delay). No `bc-` broadcast group or label exists.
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
  `owners` limits posting to owners. Admins manage any group with
  `scope: all`, while group owners manage their own group with `scope: owned`;
  posting and thread replies always require an active membership and, under
  `owners`, the owner role; a non-member admin cannot post. Group message
  history is delivery-filtered: a message is visible to its sender/group
  members with a live delivery (or creator), never as an unfiltered group-wide
  dump. New members do not see old history.
- **Sending and fan-out:** A top-level group send creates one immutable logical
  message row, one internal `group` audience created directly in `sent` state
  (snapshotting the group membership version and excluding the sender), and one
  durable fan-out job in the same transaction. The worker drains bounded batches
  (with lease/CAS/reclaim, retry/backoff, and backlog admission), branching on
  `audienceKind` (`group` snapshot vs `explicit` entries); the outbox detail
  shows progress, audience kind, target/delivered counts, attempts, errors, and
  paginated deliveries/jobs. Group send is capped by the effective send budget
  (`min` of capability claim and runtime caps) and runtime
  `max_group_recipients`; synchronous immediate-recipient conversation sends are
  also bounded by `max_sync_recipients`. Soft-deleting a group preserves history
  reads and lets an active fan-out complete; writes are disabled.
- **Forwarding:** Group/thread sends request `forwardToEmail` only when the
  signed-in user has a verified address with forwarding enabled; the label's
  default only pre-checks the form when eligible. Verification, SMTP, and
  threaded forwarded-header rules are owned by
  [`message-server.md#email-forwarding`](../../web-deploy-env/docs/message-server.md#email-forwarding).

## Vocabulary

Terminology — **audience**, **group**, **group audience**, **explicit/staged
audience**, **immediate recipients**, **thread participants**, and **delivery
recipients** — is defined by
[`web-deploy-env/docs/message-server.md#terminology`](../../web-deploy-env/docs/message-server.md#terminology).
Use those terms consistently in service docs, UI copy, error mapping, and tests.

## Threads and Conversation Sends

- **Thread creation:** From an inbox/outbox message detail without a thread, a
  sender can start a thread using any configured thread label (or no label).
  The first reply is a conversation message; for group-root messages the thread
  is group-bound, and for direct/service-root messages it becomes a standalone
  arbitrary thread. Root attachment is transactional and enforces one root
  thread per message (`thread_exists` maps to an existing thread link when
  discoverable). Root/thread reads remain delivery-filtered. Standalone thread
  create with neither a root message nor recipients is `invalid_request`.
- **Thread reply:** A thread page shows messages oldest-first with visible
  parent references (or "In reply to an earlier message" when the parent is
  hidden from the viewer). Group-thread replies offer **“Reply to group”** (the
  full current group snapshot, async fan-out) or **“Reply to selected members
  (this message only)”** (active group members only, synchronous, one message
  only, no participant/roster change; the next reply to the group still targets
  the full current group). Standalone replies offer “Reply to thread
  participants” (synchronous to current participants) or **“Add participants”**
  (supplied live auth users are added to `thread_members` within participant
  bounds and receive this synchronous reply; future omitted-recipient replies
  include them). The picker offers server-resolved candidates from the loaded
  directory page (up to 200 entries, viewer excluded) and also accepts exact
  usernames not listed, resolved server-side; for group threads selected
  recipients must be active group members. Only sender and selected recipients
  ever see a private reply, including in thread, group, and inbox reads (admins
  do not bypass delivery filtering). The service hides non-member/
  non-participant threads as not found, rejects hidden-parent `replyTo`
  references, and enforces participant/recipient bounds.
- **Recipient paths (choose deliberately):** Immediate recipients (direct send
  with `recipients`; standalone thread create/reply with supplied or omitted
  recipients targeting current/seeded participants; group-thread
  root-attach/reply with supplied `recipients`) are synchronous and omit
  `fanout`. Group snapshot sends (`POST /groups/{id}/messages` always; group
  thread root-attach/reply with `recipients` omitted) and staged audience sends
  (`/audiences` create → entries → seal → send) are asynchronous and include
  `fanout`. Request shapes are presence-strict: mismatched fields (including
  `[]`/`null`/`""`) are rejected, standalone thread create without root or
  recipients is `invalid_request`, direct >100 is `invalid_request`,
  conversation sync over `max_sync_recipients`/budget is `recipient_limit`/
  `capability_scope`, and standalone participant growth is
  `thread_participant_limit`. There is no async selected-subset thread path.
  Ordinary small sends never go through create/add/seal/send; the broadcast
  helper hides that protocol behind one action.
- **Standalone participants:** Standalone threads expose a paginated
  participant directory (`participantsCursor`) and seed participants from the
  root sender/deliveries plus the creator. The page lists participants only to
  members/participants under the read access matrix; reply candidates exclude
  the viewer, and the thread read reports `callerIsParticipant` so reply
  eligibility never depends on the displayed directory page.
- **Responses and errors:** Conversation and explicit-audience sends return the
  logical message, optional thread, `idempotentReplay`, and optional fan-out
  summary, never delivery rows. `fanout` presence is the async discriminator;
  it carries `audienceKind` (`group`/`explicit`) and optional
  `groupId`/`membershipVersion` only for group audiences. Idempotency lookup
  runs before mutable group/thread/audience checks, so replays after group
  soft-delete/member removal/thread success/sent audience return the original
  result; `thread_exists`, `recipient_not_member`, `group_post_forbidden`,
  `group_directory_forbidden`, `group_label_taken`, `group_owner_required`,
  `group_member_limit`, `recipient_limit`, `no_recipients`, `invalid_state`,
  `thread_participant_limit`, `audience_limit`, `fanout_not_retryable`, and
  `fanout_backlog_full` map to friendly page/action messages.

## Inbox, Outbox, and Transitions

Inbox and outbox lists always send `limit=20`. Cursor pagination keeps a
bounded navigation stack (maximum 20 entries) in repeated `?cursor=` parameters:
only the top entry is sent to the service, Next slides and drops the oldest at
the cap, Previous pops, and Start over resets. Changing tabs drops cursor
parameters. Invalid or service-rejected cursors render invalid-link recovery.
Group lists and group/thread message lists use bounded opaque cursors;
member/participant lists use dedicated `membersCursor`/`participantsCursor`
query keys. Sealed envelope format, route/size bounds, rotation semantics, and
`invalid_cursor` behavior are owned by
[`message-server.md#cursors`](../../web-deploy-env/docs/message-server.md#cursors);
parent page links stay within the 1024-character bound.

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

Outbox detail renders optional group/thread metadata (group link only when
`groupId` is present), fan-out progress (`state`, audience kind
`group`/`explicit`, membership version and group link only when present for
group audiences, target/delivered counts, recipient limit, attempts, last
error, failed-at), paginated deliveries and email jobs (default page limit 100
with `deliveriesCursor`/`emailJobsCursor`, `HasMore` links, and Start over;
pages follow delivery `seq` ascending), and delivery/email-job summaries only
when the service returns them (summaries are omitted above 10k rows while O(1)
fan-out counters remain). Failed fan-out shows an admin-only retry button inside
the failed-retention window; non-admins see that an admin can retry. Rendered
email-job fields are exactly `purpose`,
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
  `resolveThreadLabelView`). Labels follow the ordinary `message_labels`
  catalog grammar (no `bc-` broadcast reservation or special rendering); unknown
  thread labels fall back to "Uncategorized thread" (or raw thread label when
  safe), and unknown group labels fall back to the token. Raw catalog internals
  stay server-side.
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
  from `PUBLIC_ORIGIN` as `${PUBLIC_ORIGIN}/messages/settings/confirm` and sends
  it as the address `verificationUrl`. Missing or invalid `PUBLIC_ORIGIN` fails
  before calling the service with "Could not build the verification link."
- **`PUBLIC_ORIGIN` canonical config:** `PUBLIC_ORIGIN` is one absolute `http(s)`
  origin with no credentials, path, query, fragment, whitespace, control chars,
  or list syntax, at most 512 characters. It is canonicalized to
  `URL.origin` (lowercase scheme/host, default port omitted, non-default port
  preserved, optional trailing slash removed). Request headers (`Origin`,
  `X-Forwarded-Proto`, `Host`, request URL) are never consulted. Precedence:
  Compose supplies `https://${DOMAIN}` to the app, message, and speech
  containers; local dev defaults to `http://localhost:${PORT}` (shell override
  only); E2E sets `http://127.0.0.1:${E2E_PORT}`.
- **Service origin check:** the message service requires the shared
  `PUBLIC_ORIGIN` at startup (`https://${DOMAIN}` in Compose). When SMTP is
  enabled, it accepts a verification URL only when its canonical
  `scheme://host[:port]` origin matches that value; any other origin returns
  `400 invalid_request`. `message-server.md#sender-smtp-and-threaded-headers`
  owns canonicalization and validation.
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
- **Settings:** Fields are driven by the service's setting definitions, not a
  hardcoded key list; names, ranges, and defaults are owned by
  [`message-server.md#settings-and-retention`](../../web-deploy-env/docs/message-server.md#settings-and-retention).
  Inputs are integers validated server-side with strict `/^-?\d+$/` plus each
  definition's range; the PATCH body is a flat numeric map (no `$ACTION_*`
  fields). Invalid settings show a friendly validation error.
- **Label catalog:** Edits the bounded `message_labels` JSON and
  `message_group_max_non_admin_members` cap through Server Actions that re-check
  `isAdmin()` and validate duplicates, field bounds, label grammar,
  and cap 1–1,000 (no reserved broadcast prefix); both keys are validated
  before one transactional write and validation errors are shown inline.
- **Maintenance (GC):** "Run cleanup" prompts for confirmation and calls the
  admin GC endpoint with a 12 s client budget, below the service's 15 s write
  timeout. The response is validated as `{ result }` and renders delivery,
  message, email-job, audience (`audiencesPurged`), tombstone, and
  verification-hash counts. A timeout or mid-call transport failure reports
  that cleanup may have been partially applied and asks the user to refresh to
  check the result.
- **Group management (`/admin/messages/groups`):** Lists all groups including
  soft-deleted metadata (`scope: all`, cursor-paginated) and failed fan-out
  jobs (`state: failed`, paginated with admin retry; rows show audience kind and
  link the group only when `groupId` is present). Retry is available only inside
  the failed-retention window; invalid cursors and service errors degrade per
  section.
- **All-active broadcast (`/admin/messages/broadcast`):** Starts a durable
  record in server-only `site_config.message_broadcasts` (bounded latest 50
  within 90 days; fields `broadcastId`, `status`, optional `audienceId`,
  `excludeAuthSub`, `authOffset`, `eligibleCount`, service-counted
  `entryCount`, optional `authTotal`/`messageId`/`lastError`, timestamps; no
  `label`/`groupId`). The broadcast is a one-shot **explicit audience**
  workflow, not a group: no group or `bc-` label is created. The initiating
  admin's immutable `excludeAuthSub` is both the scan exclusion and the record
  owner identity. Only that admin can advance, abandon, or clean up the record;
  another admin sees the metadata read-only with an ownership notice and no
  controls, and their actions fail non-destructively. Before creating a
  new audience an admin runs the terminal cleanup sweep over only their own
  terminal non-sent records (`stopped`, `no_recipients`, `abandoned`) with an
  `audienceId`: DELETE each audience, clear `audienceId` on success/`not_found`,
  reconcile `invalid_state` via GET, retain the id with a retryable error on
  transient failure, and refuse to create a new audience until that owner's
  sweep succeeds. Another admin's record and `audienceId` are never swept,
  blocked on, or cleared.
  Start/retry creates-or-gets the audience with
  `clientKey = broadcast:<broadcastId>` and saves `audienceId` (lost responses
  retry idempotently; no orphan). GET reconciliation drives advance: `not_found`
  stops and clears the id (audience expired/purged; start a new broadcast);
  `sent` + `messageId` records `sent` and returns (recovering a lost send
  response); `sent` without `messageId` records terminal `sent` with no outbox
  link (message GC cascaded the job; never resent); `sealed` with zero target
  marks `no_recipients` and attempts cleanup; `sealed` with target > 0 skips to
  send; `collecting` scans. "Scan next window" ingests bounded auth pages fully
  before advancing the saved offset, skips `excludeAuthSub` (the initiating
  admin) and ineligible/duplicate users, adds eligible subs in idempotent
  batches, updates `entryCount` from the service response (not an app-side
  sum), and stops safely when the auth total drifts instead of risking skipped
  accounts. The guarantee is “eligible users observed by a bounded scan with a
  stable auth total”; constant-total auth churn can still miss an account
  (auth keyset pagination is a separate follow-up). All staged calls mint
  `message_send` with the full `groupSendBudget(limits)` (add/seal/send).
  On completion, seal freezes the service-counted target: zero target marks
  `no_recipients` and attempts cleanup/delete (retaining `audienceId` until
  success/404); positive target sends once with idempotency key
  `broadcast:<broadcastId>` and records `sent` + `messageId`. Non-transient
  structured errors (`capability_scope`, `recipient_limit`, `audience_limit`,
  `invalid_state`, `idempotency_conflict`, `idempotency_expired`,
  `no_recipients`, `not_found`) stop with cleanup and trigger GET
  reconciliation; only transport/429 rate-limit/backlog/auth-unavailable errors
  stay resumable. Abandon GETs the audience first (recording sent instead if a
  concurrent send won), then guarded DELETE; `invalid_state` reconciles via GET
  before marking `abandoned`/keeping cleanup retryable. Terminal states (`sent`,
  `no_recipients`, `stopped`, `abandoned`) never resend; only the initiating
  admin can resume or abandon, and sender exclusion is only the scan's
  `excludeAuthSub` entry property, so another eligible admin is included if
  scanned. Cap breach from `max_open_audiences_per_principal`
  returns the friendly `audience_limit` message. GC
  (`audience_retention_days`) is the mandatory backstop for crashes/leaks;
  owner cleanup is the normal path. A missing/invalid `?broadcast=` shows a
  safe notice, and history lists recent records without record internals or raw
  auth subjects, labeling them "Started by you" or "Started by another admin".

The admin calls use `MESSAGE_API_TOKEN` server-side only. An admin
service-token 401/403 is reported as rejected app credentials, never as an
expired user session.

## Capability and Security Boundary

- **Four purposes:** Seed registration requires and fail-closed validates all
  four message purposes (`message_read`, `message_send`, `message_address`,
  `message_group_manage`); schemas, TTLs, mint rates, and registration are
  owned by
  [`web-deploy-env/docs/message-server.md#purpose-registration`](../../web-deploy-env/docs/message-server.md#purpose-registration).
- **Minting:** Every user operation mints only the needed purpose with
  validated claims; no custom TTL is sent (auth applies registered defaults).
  Direct inbox/outbox reads mint `message_read` with `box: "inbox"` or
  `"outbox"` (never `"both"`). Group/thread reads mint `message_read` with
  `box: "none"` and `group_scope: "member"` for non-admins or `"all"` for admins.
  Direct sends mint `message_send` with the default `max_recipients: 1`;
  group/thread sends mint `max_recipients` from the runtime group recipient
  budget (clamped 1–1,000,000) and the service enforces the unified
  claim/runtime/sync/admission precedence. Broadcast staged-audience calls
  (create/get/entries/seal/send/delete) mint `message_send` with the full
  `groupSendBudget(limits)` budget, never the default 1; the service enforces
  that budget at entry add/seal and at send. Group create/update/delete,
  membership batches, and roles mint `message_group_manage` with
  `scope: "owned"` and the non-admin cap for non-admins, or `scope: "all"` and
  runtime `max_group_members` for admins; broadcast never uses
  `message_group_manage`. Address operations mint `message_address` with
  `action: "manage"`.
  Capabilities are server-side and never leave the server.
- **No browser secrets:** No capability, `MESSAGE_API_TOKEN`,
  `MESSAGE_SERVICE_URL`, other message server env value, raw auth `authSub`,
  email address, broadcast record internals, or full server-side view model
  object reaches a browser bundle or Client Component. A source-boundary test
  enforces module isolation and prop/view-model allowlists for direct, group,
  thread, fan-out, and broadcast surfaces; the confirm page's hidden token is
  the sole input-token exception, the settings Client Component receives only
  the viewer's own forwarding address for display/resend, and reply usernames
  are prefill-only.
- **Error normalization:** `MessageServiceError` carries only source
  (`auth`/`message`/`config`), status, sanitized code, optional retry-after
  seconds, and timeout flag. Auth session-mint 401 means the session is invalid;
  mint 400/403 contract drift is "message service unavailable" rather than a
  sign-in loop; lookup 401/403 does not mean an expired session; profile errors
  map to display-name validation; admin service-token 401/403 maps to rejected
  app credentials; group/thread/audience/errors map to friendly page/action
  messages (including `thread_exists`, visibility/post-policy denials,
  recipient limits, `audience_limit`, `fanout_backlog_full`, and failed
  fan-out retry errors). Unavailable/invalid responses degrade the affected
  page section or action with a friendly message.
- **Timeouts:** Message reads 3 s; ordinary mutations 10 s; GC 12 s; capability
  minting uses the operation's timeout; auth label/recipient lookups use one
  shared 3 s deadline with concurrency 8; the display-name profile PATCH uses
  10 s. The underlying auth client keeps its 15 s default when no timeout is
  supplied.
- **Logging:** Application failure logs contain only the operation and normalized
  source/status/code — never raw response bodies, message content, subjects,
  addresses, names, or tokens.

## Data, Schema, and Retention

- **Service data:** Message schema, runtime settings, retention/GC, and
  backup/failure rules are owned by
  [`web-deploy-env/docs/message-server.md`](../../web-deploy-env/docs/message-server.md)
  (`#storage-and-schema`, `#settings-and-retention`, `#gc-rules`). The schema is
  fresh-data-only: back up or wipe `HOST_MESSAGE_DATA_DIR` when changing schema
  across revisions; there is no runtime migration or compatibility shim. The
  admin UI reads the service's setting definitions dynamically and updates
  through the settings API/UI.
- **App-owned state:** `site_config` stores `message_labels`,
  `message_group_max_non_admin_members`, and server-only `message_broadcasts`
  records; no app-owned schema change or migration is introduced. Broadcast
  records are bounded operational state (latest 50 within 90 days, corrupt or
  oversized reads treated as empty) holding the explicit `audienceId`, service
  `entryCount`, initiator `excludeAuthSub`, scan offset/total, and optional
  `messageId`/`lastError`; they may be cleared with new-broadcast guidance, and
  message backups restore them with the rest of the app database. Terminal
  non-sent records retain `audienceId` until cleanup DELETE succeeds/returns
  `not_found`; `audience_retention_days` service GC is the backstop.
- **Host verification:** Operator-run host checks are owned by
  [`web-deploy-env/docs/message-server.md#host-verification`](../../web-deploy-env/docs/message-server.md#host-verification);
  their status remains **Operator — pending** until the operator runs and
  records them.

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
  continuous moderation sync into forward-only groups or explicit audiences.
  Broadcast recipients therefore reflect eligible accounts observed by the
  bounded scan with a stable auth total (constant-total churn can miss an
  account; auth keyset pagination is a separate follow-up), and removing an
  account afterwards does not rewrite existing audiences/groups/deliveries.
- **Content and audience lock:** Each send stores one immutable logical
  message and its recipient source (immediate recipients, group snapshot
  version, or sealed explicit audience) at send time; later group
  membership/policy changes do not rewrite existing messages or deliveries, and
  entries are immutable after seal. New group members see no old history, and a
  selected-member private reply cannot be read through a shared group/thread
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
  resends, and starting again requires a new broadcast record id. Broadcasts
  use one-shot explicit audiences (not reusable named lists): repeating a
  broadcast creates a new audience and rescans. Terminal non-sent records keep
  `audienceId` until the cleanup sweep deletes it or sees `not_found`;
  transient failures stay retryable and block new audience creation, while
  `audience_retention_days` GC is the mandatory backstop.

## Local Development and E2E

- **`npm run dev`:** Starts Next.js together with media, auth, and message when
  their `go.mod` files are present (`npm run message:dev` starts only the
  message service; `npm run dev:app` starts only Next.js). The message process
  loads `.env` + `.env.message`; `MESSAGE_API_TOKEN` resolves from the shell,
  then `.env`, then the dev default and is shared with the app. The message
  process also receives a separate service-only `MESSAGE_CURSOR_KEY` from the
  shell, `.env.message`, or a dev-only 32-byte default; it is stripped from
  non-message child environments and never sent to the app or seed. The service
  requires a non-empty API token and a cursor key of at least 32 bytes at
  startup and exits otherwise.
  `MESSAGE_SERVICE_URL` points at loopback and only the shell overrides it.
  `PUBLIC_ORIGIN` defaults to `http://localhost:${PORT}` and only the shell
  overrides it (values in `.env`/`.env.app`/`.env.message` are ignored). In
  `all` mode the Go services start and are health-waited before Next so the
  dev-only instrumentation contract registration works on a cold build (the
  message
  contract with four purposes); a health failure aborts before Next starts. Without
  SMTP in `.env.message`, inbox/outbox/send/groups/threads work while address
  writes return the friendly `email_disabled` message. `src/instrumentation.ts`
  registers media and message in independent guarded blocks. Local dev uses a
  fresh message data directory; switching schema requires wiping/restoring
  `data/message`.
- **E2E:** `npm run test:e2e` builds and starts a disposable `message-server`
  and a loopback fake SMTP/HTTP sink under `.cache/e2e`, with per-run
  `MESSAGE_API_TOKEN` and `MESSAGE_CURSOR_KEY` values,
  `PUBLIC_ORIGIN=http://127.0.0.1:${E2E_PORT}`, and SMTP first-boot settings
  that keep send rate limits and email send caps high, resend cooldown short,
  and GC interval disabled. The fixture acknowledges `DATA` with `250` (or `552`
  over its size cap), dot-unstuffs, and captures mail for assertions. Ports are
  `E2E_PORT=3100`, `E2E_MEDIA_PORT=3181`, `E2E_AUTH_PORT=3182`,
  `E2E_SPEECH_PORT=3183`, `E2E_MESSAGE_PORT=3184`, `E2E_SMTP_PORT=3185`, and
  `E2E_SMTP_HTTP_PORT=3186`. `e2e/messages.spec.ts` runs serially with retries
  disabled; each test opens a fresh browser context and signs in as needed. It
  covers signed-out/guest gates, direct labels/reply/display-name updates,
  inbox/outbox pagination with sealed cursor links (105-row inbox pages),
  forwarding address verification/cooldown/removal,
  admin settings (service-defined fields), label catalog validation (ordinary label
  grammar; no reserved prefix), member-visibility and list/room group lifecycle,
  membership batches, soft delete readability, group send/outbox fan-out with
  `audienceKind` metadata/pagination, group/standalone
  thread privacy/participants and reply labels, owner-only explicit-audience
  broadcast with second-admin read-only/sweep isolation, initiator exclusion,
  zero-recipient cleanup/open-cap/terminal states, phone-width layout, and live
  status/accessibility regressions.
  E2E runs on fresh auth/message data, so the seed registers the current contract directly.
