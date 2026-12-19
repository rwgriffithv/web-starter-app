import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getGroup,
  getInboxItem,
  getThread,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
  type GroupReadScope,
} from "@/lib/message-client";
import { resolveGroupLabelView, resolveThreadLabelView } from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { resolveUserLabels } from "../labels";
import { replySubjectFor, toInboxDetailView } from "../format";
import { MessageNav } from "../message-nav";
import { StartThreadForm } from "../threads/start-thread-form";
import { InboxActions } from "./inbox-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface InboxDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function readScopeFor(role: "admin" | "guest"): GroupReadScope {
  return role === "admin" ? "all" : "member";
}

export default async function InboxDetailPage({ params, searchParams }: InboxDetailPageProps) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const threadExistsNotice = query.threadExists === "1";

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
  const scope = readScopeFor(user.role);
  const catalog = getMessageLabelCatalog();

  let groupDisplayName: string | undefined;
  if (view.groupId) {
    try {
      const group = (await getGroup(token, scope, view.groupId)).group;
      groupDisplayName = resolveGroupLabelView(group.label, catalog).displayName;
    } catch (error) {
      logMessageFailure("inbox detail group metadata", error);
    }
  }
  let threadDisplayName: string | undefined;
  if (view.threadId) {
    try {
      const thread = (await getThread(token, scope, view.threadId)).thread;
      threadDisplayName =
        resolveThreadLabelView(thread.label, catalog)?.displayName ?? "Thread";
    } catch (error) {
      logMessageFailure("inbox detail thread metadata", error);
    }
  }

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav active={active} />
        <p className="message-back">
          <Link href={active === "archived" ? "/messages?state=archived" : "/messages"}>
            ← Back to {active === "archived" ? "archived" : "inbox"}
          </Link>
        </p>
        {threadExistsNotice ? (
          <p className="message-notice">This message already has a thread.</p>
        ) : null}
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
            {view.groupId ? (
              <>
                <dt>Group</dt>
                <dd>
                  {groupDisplayName ? (
                    <Link href={`/messages/groups/${encodeURIComponent(view.groupId)}`}>
                      {groupDisplayName}
                    </Link>
                  ) : (
                    "Group message"
                  )}
                </dd>
              </>
            ) : null}
            {view.threadId ? (
              <>
                <dt>Thread</dt>
                <dd>
                  <Link href={`/messages/threads/${encodeURIComponent(view.threadId)}`}>
                    {threadDisplayName ?? "Thread"}
                  </Link>
                </dd>
              </>
            ) : null}
            {view.replyToMessageId ? (
              <>
                <dt>Reply to</dt>
                <dd>An earlier message</dd>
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
        {view.threadId === undefined ? (
          <section className="message-section" aria-labelledby="start-thread-heading">
            <h2 id="start-thread-heading">Start a thread</h2>
            <StartThreadForm
              rootMessageId={detail.message.id}
              initialIdempotencyKey={randomUUID()}
              initialSubject={replySubjectFor(detail.message.subject)}
              threadLabels={catalog.threads.map((thread) => ({
                label: thread.label,
                displayName: thread.displayName,
              }))}
            />
          </section>
        ) : null}
      </div>
    </main>
  );
}
