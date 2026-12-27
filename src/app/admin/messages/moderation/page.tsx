import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { inputStyle } from "@/components/admin/form";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  AUTH_UNAVAILABLE_MESSAGE,
  INVALID_PAGE_LINK_MESSAGE,
  messageActionErrorMessage,
} from "@/app/messages/error-message";
import { formatUtcTimestamp } from "@/app/messages/format";
import { parseOpaqueCursor } from "@/app/messages/pagination";
import {
  MessageServiceError,
  getModerationLexicon,
  getModerationUser,
  listModerationEvents,
  logMessageFailure,
  normalizeAuthError,
  type ModerationEventsList,
  type ModerationLexicon,
  type ModerationUserDetail,
} from "@/lib/message-client";
import { formatModerationBlockList } from "@/lib/message-moderation";
import { MessageModerationControls } from "@/app/admin/users/user-forms";
import {
  ModerationBlockWordsForm,
  RevokeModerationWarningForm,
} from "./moderation-form";
import {
  directoryStateEntries,
  hasModerationDirectoryControls,
  loadModerationDirectory,
  moderationDirectoryHref,
  parseModerationDirectoryParams,
  type ModerationDirectoryIdentity,
  type ModerationDirectoryLoaded,
} from "./directory";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const BASE_PATH = "/admin/messages/moderation";

interface AdminModerationPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function lookupUserParam(raw: string | string[] | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed.length > 128) return undefined;
  return trimmed;
}

function pageError(operation: string, error: unknown): string {
  logMessageFailure(operation, error);
  if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
    return INVALID_PAGE_LINK_MESSAGE;
  }
  return messageActionErrorMessage(error, "admin");
}

function directoryAuthError(error: unknown): string {
  const normalized = normalizeAuthError(error, "lookup");
  logMessageFailure("admin moderation directory search", normalized);
  if (normalized.code === "rate_limited") {
    return messageActionErrorMessage(normalized, "admin");
  }
  return AUTH_UNAVAILABLE_MESSAGE;
}

function identityView(
  identity: ModerationDirectoryIdentity | undefined,
  authSub: string,
): { username: string; name: string; fallback: boolean } {
  if (identity?.state === "resolved") {
    return {
      username: identity.username ?? authSub,
      name: identity.name ?? "",
      fallback: false,
    };
  }
  if (identity?.state === "missing") {
    return { username: authSub, name: "Former user", fallback: true };
  }
  return { username: authSub, name: "App user", fallback: true };
}

const selectStyle = {
  width: "100%",
  padding: "0.5rem 0.75rem",
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius)",
  fontSize: "0.875rem",
  background: "var(--color-surface)",
} as const;

export default async function AdminMessageModerationPage({
  searchParams,
}: AdminModerationPageProps) {
  if (!(await isAdmin())) {
    return (
      <>
        <Header
          title="Message Moderation"
          description="Blocked words, moderation user directory, warnings, messaging bans, and audit history."
        />
        <p>Unauthorized.</p>
      </>
    );
  }
  const currentUser = await getCurrentUser();
  const params = (await searchParams) ?? {};
  const directoryParams = parseModerationDirectoryParams(params);
  const cursorParsed = parseOpaqueCursor(params.cursor);
  const eventsCursor = cursorParsed.valid ? cursorParsed.cursor : undefined;
  const userLookup = lookupUserParam(params.user);

  const directoryPromise = loadModerationDirectory(directoryParams);
  const eventsPromise: Promise<ModerationEventsList | null> = cursorParsed.valid
    ? listModerationEvents({
        limit: 20,
        ...(eventsCursor === undefined ? {} : { cursor: eventsCursor }),
      })
    : Promise.resolve(null);
  const userPromise: Promise<ModerationUserDetail | null> = userLookup
    ? getModerationUser(userLookup)
    : Promise.resolve(null);
  const [lexiconSettled, directorySettled, eventsSettled, userSettled] =
    await Promise.allSettled([
      getModerationLexicon(),
      directoryPromise,
      eventsPromise,
      userPromise,
    ]);

  let lexicon: ModerationLexicon | null = null;
  let lexiconError: string | null = null;
  if (lexiconSettled.status === "fulfilled") {
    lexicon = lexiconSettled.value;
  } else {
    lexiconError = pageError("admin moderation lexicon", lexiconSettled.reason);
  }

  let directory: ModerationDirectoryLoaded | null = null;
  let directoryError: string | null = null;
  if (directorySettled.status === "rejected") {
    directoryError = pageError("admin moderation directory", directorySettled.reason);
  } else if (!directorySettled.value.ok) {
    directoryError =
      directorySettled.value.source === "auth"
        ? directoryAuthError(directorySettled.value.error)
        : pageError("admin moderation directory", directorySettled.value.error);
  } else {
    directory = directorySettled.value;
  }

  let events: ModerationEventsList | null = null;
  let eventsError: string | null = null;
  if (!cursorParsed.valid) {
    eventsError = INVALID_PAGE_LINK_MESSAGE;
  } else if (eventsSettled.status === "fulfilled") {
    events = eventsSettled.value;
  } else {
    eventsError = pageError("admin moderation events", eventsSettled.reason);
  }

  let userDetail: ModerationUserDetail | null = null;
  let userError: string | null = null;
  if (userSettled.status === "fulfilled") {
    userDetail = userSettled.value;
  } else {
    userError = pageError("admin moderation user detail", userSettled.reason);
  }

  const preservedDirectoryEntries = directoryStateEntries(directoryParams);
  if (directoryParams.page > 1) {
    preservedDirectoryEntries.push(["page", String(directoryParams.page)]);
  }
  const eventsNextHref =
    events?.nextCursor === undefined
      ? null
      : moderationDirectoryHref(BASE_PATH, directoryParams, {
          preservePage: true,
          cursor: events.nextCursor,
          ...(userLookup === undefined ? {} : { user: userLookup }),
        });
  const eventsStartOverHref = moderationDirectoryHref(BASE_PATH, directoryParams, {
    preservePage: true,
    ...(userLookup === undefined ? {} : { user: userLookup }),
  });
  const directoryPreviousHref =
    directory !== null && directory.effectivePage > 1
      ? moderationDirectoryHref(BASE_PATH, directoryParams, {
          page: directory.effectivePage - 1,
        })
      : null;
  const directoryNextHref =
    directory !== null && directory.effectivePage < directory.totalPages
      ? moderationDirectoryHref(BASE_PATH, directoryParams, {
          page: directory.effectivePage + 1,
        })
      : null;
  const directoryFrom =
    directory === null || directory.page.total === 0 ? 0 : directory.page.offset + 1;
  const directoryTo =
    directory === null ? 0 : directory.page.offset + directory.page.users.length;

  return (
    <>
      <Header
        title="Message Moderation"
        description="Blocked words, moderation user directory, warnings, messaging bans, and audit history."
      />
      <div className="message-admin">
        <p className="message-back">
          <Link href="/admin/messages">← Back to message administration</Link>
        </p>
        <p className="message-back">
          <Link href="/admin/users">Manage users and messaging restrictions →</Link>
        </p>

        <section className="message-section" aria-labelledby="moderation-block-words-heading">
          <h2 id="moderation-block-words-heading">Blocked words</h2>
          <p className="message-help">
            App-readable (plaintext and managed) messages and display names that
            match a blocked word are rejected with nothing persisted or delivered,
            and no warning or ban is created. End-to-end encrypted messages are not
            scanned. The message service owns normalization and literal matching;
            saving replaces the whole block list with revision checking.
          </p>
          {lexiconError ? (
            <p className="message-error" role="alert">
              {lexiconError}
            </p>
          ) : lexicon ? (
            <>
              <p className="message-help">
                Revision {lexicon.revision} ·{" "}
                {lexicon.updatedAt > 0
                  ? `updated ${formatUtcTimestamp(lexicon.updatedAt)}`
                  : "not yet updated"}{" "}
                · {lexicon.terms.length} blocked word{lexicon.terms.length === 1 ? "" : "s"}
              </p>
              <ModerationBlockWordsForm
                key={lexicon.revision}
                revision={lexicon.revision}
                terms={formatModerationBlockList(lexicon.terms)}
              />
            </>
          ) : null}
        </section>

        <section className="message-section" aria-labelledby="moderation-directory-heading">
          <h2 id="moderation-directory-heading">Moderation user directory</h2>
          <p className="message-help">
            Users with at least one non-revoked warning or an active messaging ban.
            Search matches auth usernames and display names; filters and sort apply
            before pagination.
          </p>
          <form
            method="get"
            action={BASE_PATH}
            className="message-form"
            style={{ marginBottom: "1rem" }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(12rem, 1fr))",
                gap: "0.75rem",
              }}
            >
              <div className="form-group">
                <label htmlFor="moderation-directory-q">Search users</label>
                <input
                  id="moderation-directory-q"
                  name="q"
                  type="text"
                  defaultValue={directoryParams.q}
                  autoComplete="off"
                  style={inputStyle}
                />
              </div>
              <div className="form-group">
                <label htmlFor="moderation-directory-ban-status">Messaging ban</label>
                <select
                  id="moderation-directory-ban-status"
                  name="banStatus"
                  defaultValue={directoryParams.banStatus}
                  style={selectStyle}
                >
                  <option value="any">Any</option>
                  <option value="active">Active ban</option>
                  <option value="none">No active ban</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="moderation-directory-warning-status">Warning state</label>
                <select
                  id="moderation-directory-warning-status"
                  name="warningStatus"
                  defaultValue={directoryParams.warningStatus}
                  style={selectStyle}
                >
                  <option value="any">Any</option>
                  <option value="active">Active (unacknowledged)</option>
                  <option value="none">No active warning</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="moderation-directory-min-warnings">Minimum total warnings</label>
                <input
                  id="moderation-directory-min-warnings"
                  name="minWarnings"
                  type="number"
                  min={0}
                  max={1_000_000}
                  step={1}
                  defaultValue={
                    directoryParams.minWarnings === 0
                      ? ""
                      : String(directoryParams.minWarnings)
                  }
                  style={inputStyle}
                />
              </div>
              <div className="form-group">
                <label htmlFor="moderation-directory-sort">Sort by</label>
                <select
                  id="moderation-directory-sort"
                  name="sort"
                  defaultValue={directoryParams.sort}
                  style={selectStyle}
                >
                  <option value="last_warning">Last warning</option>
                  <option value="total_warnings">Total warnings</option>
                  <option value="unacknowledged_warnings">Unacknowledged warnings</option>
                  <option value="last_ban">Last ban</option>
                  <option value="ban_expiry">Active ban expiry</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="moderation-directory-dir">Direction</label>
                <select
                  id="moderation-directory-dir"
                  name="dir"
                  defaultValue={directoryParams.direction}
                  style={selectStyle}
                >
                  <option value="desc">Descending</option>
                  <option value="asc">Ascending</option>
                </select>
              </div>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <button type="submit" className="btn btn-primary">
                Apply filters
              </button>
              {hasModerationDirectoryControls(directoryParams) ? (
                <Link href={BASE_PATH}>Clear</Link>
              ) : null}
            </div>
          </form>
          {directoryError ? (
            <p className="message-error" role="alert">
              {directoryError}
            </p>
          ) : directory ? (
            <>
              {directory.searchTruncated ? (
                <p className="message-help" role="status">
                  Your search matched more than {directory.searchLimit} accounts. Only
                  the first {directory.searchLimit} matches are included; refine the
                  search to see additional users.
                </p>
              ) : null}
              {directory.page.users.length === 0 ? (
                <p className="message-empty">No moderated users match these filters.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Username</th>
                        <th>Name</th>
                        <th>Total warnings</th>
                        <th>Unacknowledged</th>
                        <th>Last warning</th>
                        <th>Active ban</th>
                        <th>Last ban</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {directory.page.users.map((user) => {
                        const identity = identityView(
                          directory.identities.get(user.authSub),
                          user.authSub,
                        );
                        return (
                          <tr key={user.authSub}>
                            <td data-label="Username">
                              {identity.fallback ? (
                                <code>{user.authSub}</code>
                              ) : (
                                identity.username
                              )}
                            </td>
                            <td data-label="Name">{identity.name}</td>
                            <td data-label="Total warnings">{user.totalWarnings}</td>
                            <td data-label="Unacknowledged">
                              {user.unacknowledgedWarnings}
                            </td>
                            <td data-label="Last warning">
                              {user.lastWarningAt === null
                                ? "—"
                                : formatUtcTimestamp(user.lastWarningAt)}
                            </td>
                            <td data-label="Active ban">
                              {user.activeBan ? (
                                <>
                                  <div>
                                    Until {formatUtcTimestamp(user.activeBan.bannedUntil)}
                                  </div>
                                  <div className="message-help">
                                    Issued by {user.activeBan.issuedBy}
                                  </div>
                                  {user.activeBan.reason ? (
                                    <div className="message-help">
                                      Reason: {user.activeBan.reason}
                                    </div>
                                  ) : null}
                                </>
                              ) : (
                                "None"
                              )}
                            </td>
                            <td data-label="Last ban">
                              {user.lastBannedAt === null
                                ? "—"
                                : formatUtcTimestamp(user.lastBannedAt)}
                            </td>
                            <td data-label="Action">
                              <Link
                                className="btn btn-outline"
                                href={moderationDirectoryHref(BASE_PATH, directoryParams, {
                                  preservePage: true,
                                  user: user.authSub,
                                })}
                              >
                                View / manage
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <nav className="message-pagination" aria-label="Moderation directory pagination">
                {directoryPreviousHref ? (
                  <Link href={directoryPreviousHref}>Previous</Link>
                ) : (
                  <span aria-disabled="true">Previous</span>
                )}
                <span>
                  Page {directory.effectivePage} of {directory.totalPages} · Showing{" "}
                  {directoryFrom}–{directoryTo} of {directory.page.total} users
                </span>
                {directoryNextHref ? (
                  <Link href={directoryNextHref}>Next</Link>
                ) : (
                  <span aria-disabled="true">Next</span>
                )}
              </nav>
            </>
          ) : null}
        </section>

        <section className="message-section" aria-labelledby="moderation-user-heading">
          <h2 id="moderation-user-heading">User moderation detail</h2>
          <form
            method="get"
            action={BASE_PATH}
            className="message-form"
            style={{ maxWidth: "32rem" }}
          >
            {preservedDirectoryEntries.map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <div className="form-group">
              <label htmlFor="moderation-user-sub">User auth sub</label>
              <input
                id="moderation-user-sub"
                name="user"
                type="text"
                defaultValue={userLookup ?? ""}
                maxLength={128}
                autoComplete="off"
                style={inputStyle}
              />
              <p className="message-help">
                Look up a user&apos;s warning history and issue or manage
                messaging warnings and bans.
              </p>
            </div>
            <button type="submit" className="btn btn-outline">
              View user
            </button>
          </form>
          {userError ? (
            <p className="message-error" role="alert">
              {userError}
            </p>
          ) : userDetail ? (
            <div className="message-moderation-detail">
              <h3>
                User <code>{userDetail.authSub}</code>
              </h3>
              <p className="message-help">
                {userDetail.activeBan
                  ? `Messaging banned until ${formatUtcTimestamp(userDetail.activeBan.bannedUntil)} (issued by ${userDetail.activeBan.issuedBy}).`
                  : "No active messaging ban."}{" "}
                Warnings: {userDetail.warningSummary.active} active,{" "}
                {userDetail.warningSummary.acknowledged} acknowledged,{" "}
                {userDetail.warningSummary.revoked} revoked,{" "}
                {userDetail.warningSummary.total} total.
              </p>
              <MessageModerationControls
                sub={userDetail.authSub}
                username={userDetail.authSub}
                activeBan={userDetail.activeBan}
                unacknowledgedWarnings={userDetail.warningSummary.active}
                totalWarnings={userDetail.warningSummary.total}
                isSelf={currentUser?.sub === userDetail.authSub}
              />
              {userDetail.warnings.length === 0 ? (
                <p className="message-empty">No warnings recorded for this user.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Reason</th>
                        <th>Issued by</th>
                        <th>Created</th>
                        <th>State</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {userDetail.warnings.map((warning) => (
                        <tr key={warning.id}>
                          <td data-label="Reason">{warning.reason}</td>
                          <td data-label="Issued by">{warning.issuedBy}</td>
                          <td data-label="Created">
                            {formatUtcTimestamp(warning.createdAt)}
                          </td>
                          <td data-label="State">
                            {warning.revokedAt !== undefined
                              ? `Revoked ${formatUtcTimestamp(warning.revokedAt)}`
                              : warning.acknowledgedAt !== undefined
                                ? `Acknowledged ${formatUtcTimestamp(warning.acknowledgedAt)}`
                                : "Active"}
                          </td>
                          <td data-label="Action">
                            {warning.revokedAt === undefined &&
                            warning.acknowledgedAt === undefined ? (
                              <RevokeModerationWarningForm
                                sub={userDetail.authSub}
                                warningId={warning.id}
                              />
                            ) : null}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </section>

        <section className="message-section" aria-labelledby="moderation-events-heading">
          <h2 id="moderation-events-heading">Recent moderation audit events</h2>
          {eventsError ? (
            <p className="message-error" role="alert">
              {eventsError}
            </p>
          ) : events ? (
            <>
              {events.events.length === 0 ? (
                <p className="message-empty">No moderation events recorded yet.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seq</th>
                        <th>When</th>
                        <th>Kind</th>
                        <th>Actor</th>
                        <th>User</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.events.map((event) => (
                        <tr key={event.seq}>
                          <td data-label="Seq">{event.seq}</td>
                          <td data-label="When">
                            {formatUtcTimestamp(event.createdAt)}
                          </td>
                          <td data-label="Kind">{event.kind}</td>
                          <td data-label="Actor">{event.actor}</td>
                          <td data-label="User">
                            {event.authSub ? <code>{event.authSub}</code> : "—"}
                          </td>
                          <td data-label="Detail">{event.detail ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(eventsNextHref || eventsCursor !== undefined) && (
                <nav className="message-pagination" aria-label="Audit event pagination">
                  {eventsCursor !== undefined ? (
                    <Link href={eventsStartOverHref}>Start over</Link>
                  ) : null}
                  {eventsNextHref ? <Link href={eventsNextHref}>Next events</Link> : null}
                </nav>
              )}
            </>
          ) : null}
        </section>
      </div>
    </>
  );
}
