import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getOutboxItem,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import { resolveGroupLabelView, resolveThreadLabelView } from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { getOwnCryptoGroupWrap } from "@/lib/message-crypto-store";
import { decodeMessageForServerView, toClientWrap } from "@/lib/message-server";
import { resolveUserLabels } from "../../labels";
import { INVALID_PAGE_LINK_MESSAGE } from "../../error-message";
import { parseOpaqueCursor, queryHref } from "../../pagination";
import {
  decodedContentView,
  opaqueContentView,
  protectionLabel,
  toOutboxDetailView,
  toOutboxFanoutProgressView,
  type MessageContentView,
} from "../../format";
import { MessageNav } from "../../message-nav";
import { E2eeMessageContent } from "../../crypto/e2ee-message-content";
import { SecureMessageForm } from "../../crypto/secure-message-form";
import { createThreadAction } from "../../threads/actions";
import { FanoutRetryButton } from "./retry-button";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface OutboxDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

async function resolveContent(
  message: Awaited<ReturnType<typeof getOutboxItem>>["message"],
  rootMessageId?: string,
): Promise<MessageContentView> {
  if (message.contentEnvelope === undefined) {
    return opaqueContentView(message.contentProtection, "metadata");
  }
  if (message.contentProtection === "e2ee") {
    return opaqueContentView("e2ee", "e2ee", message.contentEnvelope);
  }
  try {
    const decoded = await decodeMessageForServerView(message, {
      ...(rootMessageId === undefined ? {} : { rootMessageId }),
    });
    if (decoded.kind === "decoded") return decodedContentView(decoded.protection, decoded.payload);
    return opaqueContentView(
      message.contentProtection,
      decoded.kind === "e2ee" ? "e2ee" : "metadata",
      message.contentEnvelope,
    );
  } catch {
    return opaqueContentView(message.contentProtection, "invalid");
  }
}

export default async function OutboxDetailPage({ params, searchParams }: OutboxDetailPageProps) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const deliveriesCursor = parseOpaqueCursor(query.deliveriesCursor);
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

  if (!deliveriesCursor.valid) {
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

  const content = await resolveContent(detail.message);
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
  const isSender =
    detail.message.senderKind === "user" && detail.message.senderAuthSub === user.sub;
  const view = toOutboxDetailView(
    detail,
    labels,
    {
      ...(groupDisplayName === undefined ? {} : { group: groupDisplayName }),
      ...(threadDisplayName === undefined ? {} : { thread: threadDisplayName }),
    },
    content,
    { senderCanRetry: isSender },
  );
  const fanout = detail.fanout ? toOutboxFanoutProgressView(detail.fanout) : undefined;
  const fanoutActive = fanout !== undefined && !fanout.complete && !fanout.failed;

  let ownWrap = null;
  if (
    detail.message.contentProtection === "e2ee" &&
    detail.message.groupId !== undefined
  ) {
    try {
      ownWrap = toClientWrap(
        getOwnCryptoGroupWrap({
          authSub: user.sub,
          groupId: detail.message.groupId,
          activeMember: true,
        }),
      );
    } catch (error) {
      logMessageFailure("outbox own wrap", error);
    }
  }
  const canReplyInThread =
    isSender &&
    detail.message.threadId === undefined &&
    detail.fanout?.audienceKind !== "explicit" &&
    !fanoutActive;

  const deliveriesNextHref =
    view.deliveriesHasMore && view.nextDeliveriesCursor !== undefined
      ? queryHref(basePath, [["deliveriesCursor", view.nextDeliveriesCursor]])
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
          <p className="message-meta-line">
            <span className="badge badge-guest">{protectionLabel(content.protection)}</span>
          </p>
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
                  <Link href={`/messages/conversations/${encodeURIComponent(view.group.id)}`}>
                    {view.group.displayName}
                  </Link>{" "}
                  <span className="badge badge-guest">{view.group.kindLabel}</span>
                  <div className="message-meta-line">
                    {view.group.protectionLabel} · {view.group.postPolicyLabel} ·{" "}
                    {view.group.memberVisibilityLabel}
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
          {content.state === "e2ee" && content.contentEnvelope && detail.message.groupId ? (
            ownWrap ? (
              <E2eeMessageContent
                envelope={content.contentEnvelope}
                sourceApp={detail.message.sourceApp}
                groupId={detail.message.groupId}
                viewerAuthSub={user.sub}
                ownWrap={ownWrap}
              />
            ) : (
              <p className="message-notice">
                Encrypted message — open with an encryption key setup to decrypt.
              </p>
            )
          ) : (
            <>
              <div className="message-body">{view.body}</div>
              {view.actionUrl ? (
                <p>
                  <a href={view.actionUrl} rel="noopener noreferrer" target="_blank">
                    Open link
                  </a>
                </p>
              ) : null}
              {view.dataJson ? <pre className="message-data">{view.dataJson}</pre> : null}
            </>
          )}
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
              <Link href={basePath}>Refresh progress</Link>
            </p>
            {view.senderCanRetry ? (
              <FanoutRetryButton messageId={view.messageId} label="Retry failed fan-out" />
            ) : fanout.failed ? (
              <p className="message-notice">
                Only the original sender can retry this failed fan-out.
              </p>
            ) : null}
          </section>
        ) : null}

        {canReplyInThread ? (
          <section className="message-section" aria-labelledby="reply-thread-heading">
            <h2 id="reply-thread-heading">Reply in thread</h2>
            <SecureMessageForm
              action={createThreadAction}
              hiddenFields={{
                rootMessageId: detail.message.id,
                surface: "outbox",
                reference: detail.message.id,
              }}
              effectiveProtection={detail.message.contentProtection}
              sourceApp={detail.message.sourceApp}
              viewerAuthSub={user.sub}
              groupId={detail.message.groupId}
              rootMessageId={detail.message.id}
              ownWrap={ownWrap}
              submitLabel="Post first thread reply"
              showThreadLabel
              threadLabels={catalog.threads.map((thread) => ({
                label: thread.label,
                displayName: thread.displayName,
              }))}
            />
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

        {deliveriesCursor.cursor ? (
          <p className="message-pagination">
            <Link href={basePath}>Start over</Link>
          </p>
        ) : null}
      </div>
    </main>
  );
}
