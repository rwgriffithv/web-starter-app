import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getGroup,
  getInboxItem,
  getThread,
  isMessageConfigured,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import {
  canPostInGroup,
  groupReadScope,
  resolveGroupLabelView,
  resolveThreadLabelView,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import { listAllGroupMembers, toClientWrap } from "@/lib/message-server";
import { decodeMessageForServerView } from "@/lib/message-server";
import { resolveUserLabels } from "../labels";
import {
  decodedContentView,
  opaqueContentView,
  protectionLabel,
  toInboxDetailView,
  type MessageContentView,
} from "../format";
import { MessageNav } from "../message-nav";
import { SecureMessageForm } from "../crypto/secure-message-form";
import { E2eeMessageContent } from "../crypto/e2ee-message-content";
import { createThreadAction } from "../threads/actions";
import { InboxActions } from "./inbox-actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface InboxDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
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

  const message = detail.message;
  const scope = groupReadScope(user.role);
  const catalog = getMessageLabelCatalog();

  let rootMessageId: string | undefined;
  let threadDisplayName: string | undefined;
  if (message.threadId) {
    try {
      const thread = (await getThread(token, scope, message.threadId)).thread;
      rootMessageId = thread.rootMessageId;
      threadDisplayName =
        resolveThreadLabelView(thread.label, catalog)?.displayName ?? "Thread";
    } catch (error) {
      logMessageFailure("inbox detail thread metadata", error);
    }
  }

  let content: MessageContentView;
  if (message.contentEnvelope === undefined) {
    content = opaqueContentView(message.contentProtection, "metadata");
  } else if (message.contentProtection === "e2ee") {
    content = opaqueContentView("e2ee", "e2ee", message.contentEnvelope);
  } else {
    try {
      const decoded = await decodeMessageForServerView(message, {
        ...(rootMessageId === undefined ? {} : { rootMessageId }),
      });
      content =
        decoded.kind === "decoded"
          ? decodedContentView(decoded.protection, decoded.payload)
          : opaqueContentView(
              message.contentProtection,
              decoded.kind === "e2ee" ? "e2ee" : "metadata",
              message.contentEnvelope,
            );
    } catch {
      content = opaqueContentView(message.contentProtection, "invalid");
    }
  }

  const subs = message.senderAuthSub ? [message.senderAuthSub] : [];
  const labels = await resolveUserLabels(subs, {
    sub: user.sub,
    username: user.username,
  });
  const view = toInboxDetailView(detail, labels, content);
  const active = view.state === "archived" ? "archived" : "inbox";

  let groupDisplayName: string | undefined;
  let effectiveProtection = content.protection;
  let groupDeleted = false;
  let canPost = false;
  let oneMemberDirect = false;
  let groupMembershipRole: "owner" | "member" | null = null;
  let ownWrap = null;
  let coverageComplete = content.protection !== "e2ee";

  if (message.groupId) {
    try {
      const group = (await getGroup(token, scope, message.groupId)).group;
      groupDisplayName = resolveGroupLabelView(group.label, catalog).displayName;
      effectiveProtection = group.contentProtection;
      groupDeleted = group.deletedAt !== undefined;
      groupMembershipRole = group.role;
      oneMemberDirect =
        group.kind === "direct" && (group.memberCount ?? 0) <= 1;
      canPost =
        !groupDeleted &&
        group.role !== null &&
        canPostInGroup({
          role: user.role,
          membershipRole: group.role,
          postPolicy: group.postPolicy,
          isActiveMember: group.role !== null,
        });
      if (group.contentProtection === "e2ee") {
        if (group.role !== null) {
          try {
            ownWrap = toClientWrap(
              getOwnCryptoGroupWrap({
                authSub: user.sub,
                groupId: group.id,
                activeMember: true,
              }),
            );
          } catch (error) {
            logMessageFailure("inbox own wrap", error);
          }
        }
        try {
          const roster = await listAllGroupMembers(token, scope, group.id);
          coverageComplete = getCryptoGroupWrapCoverage(group.id, roster).complete;
        } catch {
          coverageComplete = false;
        }
      }
    } catch (error) {
      logMessageFailure("inbox detail group metadata", error);
    }
  } else {
    canPost = effectiveProtection !== "e2ee";
  }

  const canStartThread =
    message.threadId === undefined &&
    canPost &&
    !groupDeleted &&
    !oneMemberDirect &&
    (effectiveProtection !== "e2ee" ||
      (message.groupId !== undefined && coverageComplete && ownWrap !== null && groupMembershipRole !== null));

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
          <p className="message-meta-line">
            <span className="badge badge-guest">{protectionLabel(content.protection)}</span>
          </p>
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
                    <Link href={`/messages/conversations/${encodeURIComponent(view.groupId)}`}>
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
          {content.state === "e2ee" && content.contentEnvelope ? (
            message.groupId ? (
              <E2eeMessageContent
                envelope={content.contentEnvelope}
                sourceApp={message.sourceApp}
                groupId={message.groupId}
                {...(rootMessageId === undefined ? {} : { rootMessageId })}
                viewerAuthSub={user.sub}
                ownWrap={ownWrap}
              />
            ) : (
              <p className="message-notice">
                Encrypted message — standalone end-to-end encrypted messages are not supported.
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
          <InboxActions id={view.deliveryId} state={view.state} />
        </article>
        {canStartThread ? (
          <section className="message-section" aria-labelledby="start-thread-heading">
            <h2 id="start-thread-heading">Reply in thread</h2>
            <SecureMessageForm
              action={createThreadAction}
              hiddenFields={{
                rootMessageId: message.id,
                surface: "inbox",
                reference: detail.delivery.id,
              }}
              effectiveProtection={effectiveProtection}
              sourceApp={message.sourceApp}
              viewerAuthSub={user.sub}
              groupId={message.groupId}
              rootMessageId={message.id}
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
      </div>
    </main>
  );
}
