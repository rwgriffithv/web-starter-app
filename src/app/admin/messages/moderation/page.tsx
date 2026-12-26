import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { inputStyle } from "@/components/admin/form";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  MessageServiceError,
  getModerationLexicon,
  getModerationUser,
  listModerationEvents,
  logMessageFailure,
  type ModerationEventsList,
  type ModerationLexicon,
  type ModerationUserDetail,
} from "@/lib/message-client";
import {
  messageActionErrorMessage,
  INVALID_PAGE_LINK_MESSAGE,
} from "@/app/messages/error-message";
import { formatUtcTimestamp } from "@/app/messages/format";
import { parseOpaqueCursor, queryHref } from "@/app/messages/pagination";
import {
  formatModerationLexiconJson,
  moderationWarningSourceLabel,
} from "@/lib/message-moderation";
import { MessageModerationControls } from "@/app/admin/users/user-forms";
import {
  ModerationLexiconForm,
  RevokeModerationWarningForm,
} from "./moderation-form";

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

export default async function AdminMessageModerationPage({
  searchParams,
}: AdminModerationPageProps) {
  if (!(await isAdmin())) {
    return (
      <>
        <Header
          title="Message Moderation"
          description="Sensitive-word rules, user warnings, messaging bans, and audit history."
        />
        <p>Unauthorized.</p>
      </>
    );
  }
  const currentUser = await getCurrentUser();
  const params = (await searchParams) ?? {};
  const cursorParsed = parseOpaqueCursor(params.cursor);
  const eventsCursor = cursorParsed.valid ? cursorParsed.cursor : undefined;
  const userLookup = lookupUserParam(params.user);

  const eventsPromise: Promise<ModerationEventsList | null> = cursorParsed.valid
    ? listModerationEvents({
        limit: 20,
        ...(eventsCursor === undefined ? {} : { cursor: eventsCursor }),
      })
    : Promise.resolve(null);
  const userPromise: Promise<ModerationUserDetail | null> = userLookup
    ? getModerationUser(userLookup)
    : Promise.resolve(null);
  const [lexiconSettled, eventsSettled, userSettled] = await Promise.allSettled([
    getModerationLexicon(),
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

  const eventsNextHref =
    events?.nextCursor === undefined
      ? null
      : queryHref(BASE_PATH, [
          ["cursor", events.nextCursor],
          ["user", userLookup],
        ]);
  const eventsStartOverHref = queryHref(BASE_PATH, [["user", userLookup]]);

  return (
    <>
      <Header
        title="Message Moderation"
        description="Sensitive-word rules, user warnings, messaging bans, and audit history."
      />
      <div className="message-admin">
        <p className="message-back">
          <Link href="/admin/messages">← Back to message administration</Link>
        </p>
        <p className="message-back">
          <Link href="/admin/users">Manage users and messaging restrictions →</Link>
        </p>

        <section className="message-section" aria-labelledby="moderation-lexicon-heading">
          <h2 id="moderation-lexicon-heading">Sensitive-word lexicon</h2>
          <p className="message-help">
            Rules automatically block or warn app-readable (plaintext and managed)
            messages. End-to-end encrypted messages are not scanned. The message
            service owns normalization and literal matching; saving replaces the
            whole lexicon with revision checking.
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
                · {lexicon.terms.length} term{lexicon.terms.length === 1 ? "" : "s"}
              </p>
              <ModerationLexiconForm
                key={lexicon.revision}
                revision={lexicon.revision}
                termsJson={formatModerationLexiconJson(lexicon.terms)}
              />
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
                        <th>Source</th>
                        <th>Details</th>
                        <th>Created</th>
                        <th>State</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {userDetail.warnings.map((warning) => (
                        <tr key={warning.id}>
                          <td data-label="Reason">{warning.reason}</td>
                          <td data-label="Source">
                            {moderationWarningSourceLabel(warning.source)}
                          </td>
                          <td data-label="Details">
                            <div>Issued by {warning.issuedBy}</div>
                            {warning.matchedTerm ? (
                              <div>
                                Matched term: <code>{warning.matchedTerm}</code>
                              </div>
                            ) : null}
                            {warning.messageId ? (
                              <div>
                                Message: <code>{warning.messageId}</code>
                              </div>
                            ) : null}
                          </td>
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
