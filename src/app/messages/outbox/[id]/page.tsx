import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import {
  getOutboxItem,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import { resolveGroupLabelView, resolveThreadLabelView } from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { resolveUserLabels } from "../../labels";
import { INVALID_PAGE_LINK_MESSAGE } from "../../error-message";
import { parseOpaqueCursor, queryHref } from "../../pagination";
import { toOutboxDetailView, toOutboxFanoutProgressView } from "../../format";
import { MessageNav } from "../../message-nav";
import { FanoutRetryButton } from "./retry-button";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface OutboxDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function OutboxDetailPage({ params, searchParams }: OutboxDetailPageProps) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const deliveriesCursor = parseOpaqueCursor(query.deliveriesCursor);
  const emailJobsCursor = parseOpaqueCursor(query.emailJobsCursor);
  const basePath = `/messages/outbox/${encodeURIComponent(id)}`;

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <p>Sign in to view your messages.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  if (!isMessageConfigured()) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <p>Sign in to view your messages.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  if (!deliveriesCursor.valid || !emailJobsCursor.valid) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <MessageNav active="outbox" />
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={basePath}>Start over</Link>
        </div>
      </main>
    );
  }

  let detail;
  try {
    detail = await getOutboxItem(token, id, {
      ...(deliveriesCursor.cursor === undefined
        ? {}
        : { deliveriesCursor: deliveriesCursor.cursor }),
      ...(emailJobsCursor.cursor === undefined
        ? {}
        : { emailJobsCursor: emailJobsCursor.cursor }),
    });
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.status === 404 || error.code === "not_found")
    ) {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Message not found</h1>
            <p>This message is not available.</p>
            <Link href="/messages/outbox">Back to outbox</Link>
          </div>
        </main>
      );
    }
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Sent message</h1>
            <MessageNav active="outbox" />
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={basePath}>Start over</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("outbox detail", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <p>Messages are unavailable right now.</p>
          <Link href={basePath}>Reload</Link>
        </div>
      </main>
    );
  }

  const recipients = detail.deliveries.map((delivery) => delivery.recipientAuthSub);
  const labels = await resolveUserLabels(recipients, {
    sub: user.sub,
    username: user.username,
  });
  const catalog = getMessageLabelCatalog();
  const groupDisplayName = detail.group
    ? resolveGroupLabelView(detail.group.label, catalog).displayName
    : undefined;
  const threadDisplayName = detail.thread
    ? (resolveThreadLabelView(detail.thread.label, catalog)?.displayName ?? "Thread")
    : undefined;
  const view = toOutboxDetailView(detail, labels, {
    ...(groupDisplayName === undefined ? {} : { group: groupDisplayName }),
    ...(threadDisplayName === undefined ? {} : { thread: threadDisplayName }),
  });
  const fanout = detail.fanout ? toOutboxFanoutProgressView(detail.fanout) : undefined;
  const fanoutActive = fanout !== undefined && !fanout.complete && !fanout.failed;
  const admin = fanout?.failed ? await isAdmin() : false;

  const refreshHref = queryHref(basePath, [
    ["deliveriesCursor", deliveriesCursor.cursor],
    ["emailJobsCursor", emailJobsCursor.cursor],
  ]);
  const deliveriesNextHref =
    view.deliveriesHasMore && view.nextDeliveriesCursor !== undefined
      ? queryHref(basePath, [
          ["deliveriesCursor", view.nextDeliveriesCursor],
          ["emailJobsCursor", emailJobsCursor.cursor],
        ])
      : null;
  const emailJobsNextHref =
    view.emailJobsHasMore && view.nextEmailJobsCursor !== undefined
      ? queryHref(basePath, [
          ["deliveriesCursor", deliveriesCursor.cursor],
          ["emailJobsCursor", view.nextEmailJobsCursor],
        ])
      : null;

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav active="outbox" />
        <p className="message-back">
          <Link href="/messages/outbox">← Back to outbox</Link>
        </p>
        <article className="message-detail">
          <h1>{view.subject}</h1>
          <dl className="message-meta-list">
            <dt>Kind</dt>
            <dd>{view.kind}</dd>
            <dt>Sent</dt>
            <dd>{view.createdAtLabel}</dd>
            <dt>Recipient limit</dt>
            <dd>{view.recipientLimit}</dd>
            {view.group ? (
              <>
                <dt>Group</dt>
                <dd>
                  <Link href={`/messages/groups/${encodeURIComponent(view.group.id)}`}>
                    {view.group.displayName}
                  </Link>{" "}
                  <span className="badge badge-guest">{view.group.kindLabel}</span>
                  <div className="message-meta-line">
                    {view.group.postPolicyLabel} · {view.group.memberVisibilityLabel}
                  </div>
                </dd>
              </>
            ) : null}
            {view.thread ? (
              <>
                <dt>Thread</dt>
                <dd>
                  <Link href={`/messages/threads/${encodeURIComponent(view.thread.id)}`}>
                    {view.thread.displayName}
                  </Link>
                </dd>
              </>
            ) : null}
          </dl>
          <div className="message-body">{view.body}</div>
          {view.actionUrl ? (
            <p>
              <a href={view.actionUrl} rel="noopener noreferrer" target="_blank">
                Open link
              </a>
            </p>
          ) : null}
          {view.dataJson ? <pre className="message-data">{view.dataJson}</pre> : null}
        </article>

        {fanout ? (
          <section className="message-section" aria-labelledby="fanout-heading">
            <h2 id="fanout-heading">Fan-out</h2>
            <div className="message-status" aria-live="polite">
              {fanout.stateLabel} · {fanout.audienceKindLabel} · {fanout.deliveredCount} of{" "}
              {fanout.targetCount} deliveries · {fanout.attempts} attempt(s)
            </div>
            <dl className="message-meta-list">
              <dt>State</dt>
              <dd>{fanout.stateLabel}</dd>
              <dt>Audience</dt>
              <dd>{fanout.audienceKindLabel}</dd>
              {fanout.membershipVersion !== undefined ? (
                <>
                  <dt>Membership version</dt>
                  <dd>{fanout.membershipVersion}</dd>
                </>
              ) : null}
              <dt>Target count</dt>
              <dd>{fanout.targetCount}</dd>
              <dt>Delivered count</dt>
              <dd>{fanout.deliveredCount}</dd>
              <dt>Recipient limit</dt>
              <dd>{fanout.recipientLimit}</dd>
              <dt>Attempts</dt>
              <dd>{fanout.attempts}</dd>
              {fanout.lastError ? (
                <>
                  <dt>Last error</dt>
                  <dd>{fanout.lastError}</dd>
                </>
              ) : null}
              {fanout.failedAtLabel ? (
                <>
                  <dt>Failed at</dt>
                  <dd>{fanout.failedAtLabel}</dd>
                </>
              ) : null}
            </dl>
            <p className="message-pagination">
              <Link href={refreshHref}>Refresh progress</Link>
            </p>
            {fanout.failed ? (
              admin ? (
                <FanoutRetryButton messageId={view.messageId} />
              ) : (
                <p className="message-notice">
                  An admin can retry this failed fan-out within its retention window.
                </p>
              )
            ) : null}
          </section>
        ) : null}

        <section className="message-section" aria-labelledby="deliveries-heading">
          <h2 id="deliveries-heading">Deliveries</h2>
          {view.deliverySummary ? (
            <p className="message-meta-line">
              Total {view.deliverySummary.total} · Unread {view.deliverySummary.unread ?? 0} · Read{" "}
              {view.deliverySummary.read ?? 0} · Archived {view.deliverySummary.archived ?? 0} ·
              Deleted {view.deliverySummary.deleted ?? 0}
            </p>
          ) : null}
          {view.deliveries.length === 0 ? (
            fanoutActive ? (
              <p className="message-notice">
                Fan-out is still in progress; deliveries will appear as they are created.
              </p>
            ) : (
              <p>No deliveries.</p>
            )
          ) : (
            <ul className="message-detail-list">
              {view.deliveries.map((delivery, index) => (
                <li key={index} className="message-detail-card">
                  <dl className="message-meta-list">
                    <dt>Recipient</dt>
                    <dd>
                      <span className="message-sender">{delivery.recipientLabel}</span>{" "}
                      {delivery.recipientAdmin ? (
                        <span className="badge badge-admin">Admin</span>
                      ) : null}
                    </dd>
                    <dt>State</dt>
                    <dd>{delivery.stateLabel}</dd>
                    {delivery.readAtLabel ? (
                      <>
                        <dt>Read at</dt>
                        <dd>{delivery.readAtLabel}</dd>
                      </>
                    ) : null}
                    {delivery.archivedAtLabel ? (
                      <>
                        <dt>Archived at</dt>
                        <dd>{delivery.archivedAtLabel}</dd>
                      </>
                    ) : null}
                    {delivery.deletedAtLabel ? (
                      <>
                        <dt>Deleted at</dt>
                        <dd>{delivery.deletedAtLabel}</dd>
                      </>
                    ) : null}
                    <dt>Created</dt>
                    <dd>{delivery.createdAtLabel}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {deliveriesNextHref ? (
            <nav className="message-pagination" aria-label="Delivery pagination">
              <Link href={deliveriesNextHref}>More deliveries</Link>
            </nav>
          ) : null}
        </section>

        <section className="message-section" aria-labelledby="email-jobs-heading">
          <h2 id="email-jobs-heading">Email jobs</h2>
          {view.emailJobSummary ? (
            <p className="message-meta-line">
              Total {view.emailJobSummary.total} · Pending {view.emailJobSummary.pending ?? 0} ·
              Sending {view.emailJobSummary.sending ?? 0} · Sent {view.emailJobSummary.sent ?? 0} ·
              Failed {view.emailJobSummary.failed ?? 0} · Skipped {view.emailJobSummary.skipped ?? 0}
            </p>
          ) : null}
          {view.emailJobs.length === 0 ? (
            fanoutActive ? (
              <p className="message-notice">
                Email jobs will appear as fan-out creates deliveries.
              </p>
            ) : (
              <p>No email jobs.</p>
            )
          ) : (
            <ul className="message-detail-list">
              {view.emailJobs.map((job, index) => (
                <li key={index} className="message-detail-card">
                  <dl className="message-meta-list">
                    <dt>Purpose</dt>
                    <dd>{job.purpose}</dd>
                    <dt>State</dt>
                    <dd>{job.state}</dd>
                    <dt>Attempts</dt>
                    <dd>{job.attempts}</dd>
                    {job.skipReason !== undefined ? (
                      <>
                        <dt>Skip reason</dt>
                        <dd>{job.skipReason}</dd>
                      </>
                    ) : null}
                    {job.lastError !== undefined ? (
                      <>
                        <dt>Last error</dt>
                        <dd>{job.lastError}</dd>
                      </>
                    ) : null}
                    {job.nextAttemptAt !== undefined ? (
                      <>
                        <dt>Next attempt</dt>
                        <dd>{job.nextAttemptAt}</dd>
                      </>
                    ) : null}
                    {job.sentAt !== undefined ? (
                      <>
                        <dt>Sent</dt>
                        <dd>{job.sentAt}</dd>
                      </>
                    ) : null}
                    <dt>Created</dt>
                    <dd>{job.createdAt}</dd>
                    <dt>Updated</dt>
                    <dd>{job.updatedAt}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          {emailJobsNextHref ? (
            <nav className="message-pagination" aria-label="Email job pagination">
              <Link href={emailJobsNextHref}>More email jobs</Link>
            </nav>
          ) : null}
        </section>

        {deliveriesCursor.cursor || emailJobsCursor.cursor ? (
          <p className="message-pagination">
            <Link href={basePath}>Start over</Link>
          </p>
        ) : null}
      </div>
    </main>
  );
}
