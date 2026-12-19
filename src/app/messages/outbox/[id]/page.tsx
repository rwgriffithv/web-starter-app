import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getOutboxItem,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import { resolveUserLabels } from "../../labels";
import { toOutboxDetailView } from "../../format";
import { MessageNav } from "../../message-nav";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface OutboxDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function OutboxDetailPage({ params }: OutboxDetailPageProps) {
  const { id } = await params;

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

  let detail;
  try {
    detail = await getOutboxItem(token, id);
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
    logMessageFailure("outbox detail", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Sent message</h1>
          <p>Messages are unavailable right now.</p>
          <Link href={`/messages/outbox/${encodeURIComponent(id)}`}>Reload</Link>
        </div>
      </main>
    );
  }

  const recipients = detail.deliveries.map((delivery) => delivery.recipientAuthSub);
  const labels = await resolveUserLabels(recipients, {
    sub: user.sub,
    username: user.username,
  });
  const view = toOutboxDetailView(detail, labels);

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

        <section className="message-section" aria-labelledby="deliveries-heading">
          <h2 id="deliveries-heading">Deliveries</h2>
          {view.deliveries.length === 0 ? (
            <p>No deliveries.</p>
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
        </section>

        <section className="message-section" aria-labelledby="email-jobs-heading">
          <h2 id="email-jobs-heading">Email jobs</h2>
          {view.emailJobs.length === 0 ? (
            <p>No email jobs.</p>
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
        </section>
      </div>
    </main>
  );
}
