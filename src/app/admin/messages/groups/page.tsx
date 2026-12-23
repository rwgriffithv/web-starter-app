import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/header";
import { getSessionToken, isAdmin } from "@/lib/auth";
import {
  isMessageConfigured,
  listFanoutJobs,
  listGroups,
  logMessageFailure,
  MessageServiceError,
  type FanoutJobsList,
  type GroupList,
} from "@/lib/message-client";
import { resolveGroupLabelView } from "@/lib/message-groups";
import { getMessageGroupNonAdminCap, getMessageLabelCatalog } from "@/lib/message-labels";
import {
  messageActionErrorMessage,
  INVALID_PAGE_LINK_MESSAGE,
} from "@/app/messages/error-message";
import { parseOpaqueCursor, queryHref } from "@/app/messages/pagination";
import { toFanoutJobView, toGroupView } from "@/app/messages/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const BASE_PATH = "/admin/messages/groups";

interface AdminGroupsPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AdminMessageGroupsPage({
  searchParams,
}: AdminGroupsPageProps) {
  const params = (await searchParams) ?? {};
  const cursorParsed = parseOpaqueCursor(params.cursor);
  const fanoutCursorParsed = parseOpaqueCursor(params.fanoutCursor);

  if (!(await isAdmin())) {
    return (
      <>
        <Header
          title="Message Groups"
          description="Read-only all-group view and failed fan-out discovery."
        />
        <p>Unauthorized.</p>
      </>
    );
  }

  const invalidCursor = !cursorParsed.valid || !fanoutCursorParsed.valid;
  const groupsCursor = cursorParsed.valid ? cursorParsed.cursor : undefined;
  const fanoutCursor = fanoutCursorParsed.valid ? fanoutCursorParsed.cursor : undefined;
  const configured = isMessageConfigured();
  const token = configured ? await getSessionToken() : null;

  let groupsResult: GroupList | null = null;
  let groupsError: string | null = null;
  let fanoutResult: FanoutJobsList | null = null;
  let fanoutError: string | null = null;

  if (configured && token && !invalidCursor) {
    const [groupsSettled, fanoutSettled] = await Promise.allSettled([
      listGroups(token, {
        scope: "all",
        limit: 50,
        includeDeleted: true,
        ...(groupsCursor === undefined ? {} : { cursor: groupsCursor }),
      }),
      listFanoutJobs({
        limit: 20,
        state: "failed",
        ...(fanoutCursor === undefined ? {} : { cursor: fanoutCursor }),
      }),
    ]);
    if (groupsSettled.status === "fulfilled") {
      groupsResult = groupsSettled.value;
    } else {
      logMessageFailure("admin group list", groupsSettled.reason);
      groupsError =
        groupsSettled.reason instanceof MessageServiceError &&
        groupsSettled.reason.code === "invalid_cursor"
          ? INVALID_PAGE_LINK_MESSAGE
          : messageActionErrorMessage(groupsSettled.reason, "admin");
    }
    if (fanoutSettled.status === "fulfilled") {
      fanoutResult = fanoutSettled.value;
    } else {
      logMessageFailure("admin failed fanout list", fanoutSettled.reason);
      fanoutError =
        fanoutSettled.reason instanceof MessageServiceError &&
        fanoutSettled.reason.code === "invalid_cursor"
          ? INVALID_PAGE_LINK_MESSAGE
          : messageActionErrorMessage(fanoutSettled.reason, "admin");
    }
  }

  const catalog = getMessageLabelCatalog();
  const nonAdminCap = getMessageGroupNonAdminCap();
  const groupRows = (groupsResult?.groups ?? []).map((group) =>
    toGroupView(group, resolveGroupLabelView(group.label, catalog).displayName),
  );
  const fanoutRows = (fanoutResult?.jobs ?? []).map((job) => toFanoutJobView(job));

  const groupsNextHref =
    groupsResult?.nextCursor === undefined
      ? null
      : queryHref(BASE_PATH, [
          ["cursor", groupsResult.nextCursor],
          ["fanoutCursor", fanoutCursor],
        ]);
  const fanoutNextHref =
    fanoutResult?.nextCursor === undefined
      ? null
      : queryHref(BASE_PATH, [
          ["cursor", groupsCursor],
          ["fanoutCursor", fanoutResult.nextCursor],
        ]);

  return (
    <>
      <Header
        title="Message Groups"
        description="Read-only all-group view including direct and deleted groups, and failed fan-out discovery."
      />
      <div className="message-admin">
        <p className="message-back">
          <Link href="/admin/messages">← Back to message settings</Link>
        </p>
        <p className="message-meta-line">
          Label catalog entries: {catalog.groups.length} group labels, {catalog.threads.length} thread
          labels · non-admin member cap {nonAdminCap}
        </p>
        <p className="message-notice">
          Admin reads are read-only. Group management is owner-only; failed fan-out retries are
          sender-only from the sender&apos;s own outbox.
        </p>

        {!configured ? (
          <p className="message-error">
            {messageActionErrorMessage(
              new MessageServiceError({ source: "config", status: 0, code: "not_configured" }),
              "admin",
            )}
          </p>
        ) : !token ? (
          <p className="message-error">Sign in as an admin to view message groups.</p>
        ) : invalidCursor ? (
          <div>
            <p className="message-error">{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={BASE_PATH}>Start over</Link>
          </div>
        ) : (
          <>
            <section className="message-section" aria-labelledby="admin-groups-heading">
              <h2 id="admin-groups-heading">Groups</h2>
              {groupsError ? (
                <p className="message-error">{groupsError}</p>
              ) : groupRows.length === 0 ? (
                <p className="message-empty">No groups.</p>
              ) : (
                <ul className="message-list">
                  {groupRows.map((group) => (
                    <li key={group.id} className="message-card">
                      <Link
                        href={`/messages/conversations/${encodeURIComponent(group.id)}`}
                        className="message-card-link"
                      >
                        <span className="message-meta">
                          <span className="message-sender">{group.displayName}</span>
                          <span className="badge badge-guest">{group.kindLabel}</span>
                          <span className="badge badge-guest">{group.protectionLabel}</span>
                          {group.deleted ? (
                            <span className="badge badge-guest">Deleted</span>
                          ) : null}
                        </span>
                        <span className="message-meta-line">
                          {group.label} · {group.postPolicyLabel} ·{" "}
                          {group.memberVisibilityLabel}
                          {group.memberCount === undefined ? "" : ` · ${group.memberCount} members`}
                          {` · limit ${group.memberLimit}`}
                          {group.deletedAtLabel ? ` · deleted ${group.deletedAtLabel}` : ""}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {groupsNextHref ? (
                <nav className="message-pagination" aria-label="Group pagination">
                  <Link href={groupsNextHref}>More groups</Link>
                </nav>
              ) : null}
            </section>

            <section className="message-section" aria-labelledby="failed-fanout-heading">
              <h2 id="failed-fanout-heading">Failed fan-out jobs (read-only)</h2>
              <p className="message-help">
                Failed fan-out metadata only. Only the original sender can retry their own failed
                fan-out from their outbox; admin discovery has no retry control.
              </p>
              {fanoutError ? (
                <p className="message-error">{fanoutError}</p>
              ) : fanoutRows.length === 0 ? (
                <p className="message-empty">No failed fan-out jobs.</p>
              ) : (
                <ul className="message-detail-list">
                  {fanoutRows.map((job) => (
                    <li key={job.messageId} className="message-detail-card">
                      <dl className="message-meta-list">
                        <dt>Message</dt>
                        <dd>Message metadata retained; sender outbox owns retry.</dd>
                        <dt>Audience</dt>
                        <dd>{job.audienceKindLabel}</dd>
                        {job.groupId ? (
                          <>
                            <dt>Group</dt>
                            <dd>
                              <Link
                                href={`/messages/conversations/${encodeURIComponent(job.groupId)}`}
                              >
                                View group
                              </Link>
                            </dd>
                          </>
                        ) : null}
                        <dt>State</dt>
                        <dd>{job.stateLabel}</dd>
                        <dt>Target count</dt>
                        <dd>{job.targetCount}</dd>
                        <dt>Delivered count</dt>
                        <dd>{job.deliveredCount}</dd>
                        <dt>Attempts</dt>
                        <dd>{job.attempts}</dd>
                        {job.membershipVersion !== undefined ? (
                          <>
                            <dt>Membership version</dt>
                            <dd>{job.membershipVersion}</dd>
                          </>
                        ) : null}
                        {job.lastError ? (
                          <>
                            <dt>Last error</dt>
                            <dd>{job.lastError}</dd>
                          </>
                        ) : null}
                        {job.failedAtLabel ? (
                          <>
                            <dt>Failed at</dt>
                            <dd>{job.failedAtLabel}</dd>
                          </>
                        ) : null}
                        <dt>Created</dt>
                        <dd>{job.createdAtLabel}</dd>
                        <dt>Updated</dt>
                        <dd>{job.updatedAtLabel}</dd>
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
              {fanoutNextHref ? (
                <nav className="message-pagination" aria-label="Failed fan-out pagination">
                  <Link href={fanoutNextHref}>More failed jobs</Link>
                </nav>
              ) : null}
            </section>

            {(cursorParsed.cursor || fanoutCursorParsed.cursor) && (
              <p className="message-pagination">
                <Link href={BASE_PATH}>Start over</Link>
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}
