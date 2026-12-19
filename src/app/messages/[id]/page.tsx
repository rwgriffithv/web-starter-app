import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getInboxItem,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import { resolveUserLabels } from "../labels";
import { toInboxDetailView } from "../format";
import { MessageNav } from "../message-nav";
import { InboxActions } from "./inbox-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface InboxDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function InboxDetailPage({ params }: InboxDetailPageProps) {
  const { id } = await params;

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Message</h1>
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
          <h1>Message</h1>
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
          <h1>Message</h1>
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
    detail = await getInboxItem(token, id);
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
            <Link href="/messages">Back to inbox</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("inbox detail", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Message</h1>
          <p>Messages are unavailable right now.</p>
          <Link href={`/messages/${encodeURIComponent(id)}`}>Reload</Link>
        </div>
      </main>
    );
  }

  const subs = detail.message.senderAuthSub ? [detail.message.senderAuthSub] : [];
  const labels = await resolveUserLabels(subs, {
    sub: user.sub,
    username: user.username,
  });
  const view = toInboxDetailView(detail, labels);
  const active = view.state === "archived" ? "archived" : "inbox";

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav active={active} />
        <p className="message-back">
          <Link href={active === "archived" ? "/messages?state=archived" : "/messages"}>
            ← Back to {active === "archived" ? "archived" : "inbox"}
          </Link>
        </p>
        <article className="message-detail">
          <h1>{view.subject}</h1>
          <dl className="message-meta-list">
            <dt>From</dt>
            <dd>
              <span className="message-sender">{view.senderLabel}</span>{" "}
              {view.senderAdmin ? <span className="badge badge-admin">Admin</span> : null}
            </dd>
            <dt>To</dt>
            <dd>{view.recipientLabel}</dd>
            <dt>Kind</dt>
            <dd>{view.kind}</dd>
            <dt>State</dt>
            <dd>{view.stateLabel}</dd>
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
          {view.reply ? (
            <p>
              <Link
                href={`/messages/new?to=${encodeURIComponent(view.reply.username)}&subject=${encodeURIComponent(view.reply.subject)}`}
              >
                Reply
              </Link>
            </p>
          ) : null}
          <InboxActions id={view.deliveryId} state={view.state} />
        </article>
      </div>
    </main>
  );
}
