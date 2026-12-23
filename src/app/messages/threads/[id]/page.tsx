import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getInboxItem,
  getOutboxItem,
  getThread,
  listGroupMessages,
  listThreadMessages,
  listThreadParticipants,
  logMessageFailure,
  MessageServiceError,
  type Message,
  type MessageListItem,
} from "@/lib/message-client";
import {
  canPostInGroup,
  resolveThreadLabelView,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import {
  decodeMessageForServerView,
  getConversationForViewer,
  listAllGroupMembers,
  toClientWrap,
} from "@/lib/message-server";
import { resolveUserLabels } from "../../labels";
import {
  decodedContentView,
  opaqueContentView,
  protectionLabel,
  formatUtcTimestamp,
  toConversationMessageRowView,
  toThreadView,
  type MessageContentView,
} from "../../format";
import { MessageNav } from "../../message-nav";
import { INVALID_PAGE_LINK_MESSAGE, messageActionErrorMessage } from "../../error-message";
import {
  nextCursorHref,
  parseCursorStack,
  previousCursorHref,
  topCursor,
} from "../../pagination";
import { SecureMessageForm } from "../../crypto/secure-message-form";
import { buildThreadTree } from "../../thread-tree";
import { E2eeMessageContent } from "../../crypto/e2ee-message-content";
import { sendThreadReplyAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

interface ThreadPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

async function resolveContent(
  message: Message,
  rootMessageId: string | undefined,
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

async function findGroupRoot(
  token: string,
  scope: "member" | "all",
  groupId: string,
  rootId: string,
): Promise<MessageListItem | null> {
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await listGroupMessages(token, scope, groupId, {
      limit: 50,
      includeContent: true,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const match = result.messages.find((item) => item.message.id === rootId);
    if (match) return match;
    if (result.nextCursor === undefined) return null;
    cursor = result.nextCursor;
  }
  return null;
}

function plainPreview(content: MessageContentView): string {
  if (content.state === "decoded") return content.subject ?? "(no subject)";
  if (content.state === "e2ee") return "Encrypted message";
  return "Message";
}

export default async function ThreadPage({ params, searchParams }: ThreadPageProps) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Thread</h1>
          <p>Sign in to view this thread.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  let scope: "member" | "all" = user.role === "admin" ? "all" : "member";
  let threadResult;
  try {
    try {
      threadResult = await getThread(token, scope, id);
    } catch (error) {
      if (scope !== "all") throw error;
      threadResult = await getThread(token, "member", id);
      scope = "member";
    }
  } catch (error) {
    if (error instanceof MessageServiceError && (error.status === 404 || error.code === "not_found")) {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Thread not found</h1>
            <p>This thread is not available.</p>
            <Link href="/messages">Back to conversations</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("thread read", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Thread</h1>
          <p>{messageActionErrorMessage(error)}</p>
        </div>
      </main>
    );
  }
  const thread = threadResult.thread;
  const catalog = getMessageLabelCatalog();
  const labelView = resolveThreadLabelView(thread.label, catalog);
  const threadView = toThreadView(thread, labelView?.displayName ?? "Thread");

  let access = null;
  if (thread.groupId) {
    try {
      access = await getConversationForViewer(token, user, thread.groupId);
    } catch (error) {
      logMessageFailure("thread conversation access", error);
    }
    if (access === null) {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Thread not found</h1>
            <p>This thread is not available.</p>
          </div>
        </main>
      );
    }
    scope = access.readScope;
  }

  const participants: string[] = [];
  if (!thread.groupId) {
    try {
      let participantCursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const result = await listThreadParticipants(token, scope, thread.id, {
          limit: 200,
          ...(participantCursor === undefined ? {} : { cursor: participantCursor }),
        });
        participants.push(...result.participants.map((item) => item.authSub));
        if (result.nextCursor === undefined) break;
        participantCursor = result.nextCursor;
      }
    } catch (error) {
      logMessageFailure("thread participants", error);
    }
  }

  const parsedStack = parseCursorStack(query.cursor);
  if (!parsedStack.valid) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Thread</h1>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={`/messages/threads/${encodeURIComponent(thread.id)}`}>Start over</Link>
        </div>
      </main>
    );
  }
  const cursor = topCursor(parsedStack.stack);
  let messagesResult;
  try {
    messagesResult = await listThreadMessages(token, scope, thread.id, {
      limit: 50,
      includeContent: true,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Thread</h1>
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={`/messages/threads/${encodeURIComponent(thread.id)}`}>Start over</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("thread messages", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Thread</h1>
          <p>{messageActionErrorMessage(error)}</p>
        </div>
      </main>
    );
  }

  let rootItem: MessageListItem | null = null;
  if (thread.groupId) {
    try {
      rootItem = await findGroupRoot(token, scope, thread.groupId, thread.rootMessageId);
    } catch (error) {
      logMessageFailure("thread root lookup", error);
    }
  } else {
    try {
      const outbox = await getOutboxItem(token, thread.rootMessageId);
      rootItem = { message: outbox.message };
    } catch {
      const rootDelivery = query.rootDelivery;
      if (typeof rootDelivery === "string" && rootDelivery.length > 0) {
        try {
          const inbox = await getInboxItem(token, rootDelivery);
          if (inbox.message.id === thread.rootMessageId) {
            rootItem = { message: inbox.message, delivery: inbox.delivery };
          }
        } catch {
          rootItem = null;
        }
      }
    }
  }

  const e2ee = (thread.contentProtection ?? rootItem?.message.contentProtection) === "e2ee";
  let ownWrap = null;
  if (e2ee && thread.groupId && access?.membershipRole) {
    try {
      ownWrap = toClientWrap(
        getOwnCryptoGroupWrap({
          authSub: user.sub,
          groupId: thread.groupId,
          activeMember: access.membershipRole !== null,
        }),
      );
    } catch (error) {
      logMessageFailure("thread own wrap", error);
    }
  }
  let coverageComplete = !e2ee;
  if (e2ee && thread.groupId) {
    try {
      const roster = await listAllGroupMembers(token, scope, thread.groupId);
      coverageComplete = getCryptoGroupWrapCoverage(thread.groupId, roster).complete;
    } catch {
      coverageComplete = false;
    }
  }

  const orderedMessages = messagesResult.messages;
  const subs: string[] = [];
  for (const item of orderedMessages) {
    if (item.message.senderAuthSub) subs.push(item.message.senderAuthSub);
  }
  if (rootItem?.message.senderAuthSub) subs.push(rootItem.message.senderAuthSub);
  const labels = await resolveUserLabels(subs, { sub: user.sub, username: user.username });

  const rootContent = rootItem ? await resolveContent(rootItem.message, undefined) : null;
  const treeEntries = buildThreadTree(
    orderedMessages.map((item) => ({
      item,
      id: item.message.id,
      replyToMessageId: item.message.replyToMessageId,
    })),
    { rootMessageId: thread.rootMessageId },
  );
  const previews = new Map<string, string>();
  const replyRows = [];
  for (const entry of treeEntries) {
    const item = entry.item.item;
    const content = await resolveContent(item.message, thread.rootMessageId);
    previews.set(item.message.id, plainPreview(content));
    replyRows.push({
      item,
      depth: entry.depth,
      flattened: entry.flattened,
      orphan: entry.orphan,
      content,
      view: toConversationMessageRowView(item, labels, { content }),
    });
  }

  const rootProtection = rootContent?.protection ?? thread.contentProtection;
  const effectiveProtection = thread.contentProtection ?? rootProtection ?? "plaintext";
  let canPost = false;
  if (thread.groupId && access) {
    canPost =
      access.mode !== "admin_read_only" &&
      access.group.deletedAt === undefined &&
      access.membershipRole !== null &&
      canPostInGroup({
        role: user.role,
        membershipRole: access.membershipRole,
        postPolicy: access.group.postPolicy,
        isActiveMember: access.membershipRole !== null,
      });
  } else if (!thread.groupId) {
    const isParticipant = participants.includes(user.sub);
    canPost = isParticipant && effectiveProtection !== "e2ee";
  }
  if (e2ee && !coverageComplete) canPost = false;
  if (e2ee && ownWrap === null) canPost = false;
  const rootIsGroupLessE2ee = !thread.groupId && rootProtection === "e2ee";

  const stack = parsedStack.stack;
  const replyToOptions = [
    ...(rootItem
      ? [{ value: rootItem.message.id, label: `Root: ${plainPreview(rootContent ?? opaqueContentView(effectiveProtection, "metadata"))}` }]
      : []),
    ...replyRows.slice(0, 20).map(({ item, content }) => ({
      value: item.message.id,
      label: `${plainPreview(content)} (${formatUtcTimestamp(item.message.createdAt)})`,
    })),
  ];
  // A `?replyTo=` target from a reply link is preselected only when it is a
  // real message on this page; append it when it fell outside the option cap.
  const requestedReplyTo = typeof query.replyTo === "string" ? query.replyTo : undefined;
  let initialReplyToMessageId: string | undefined;
  if (requestedReplyTo !== undefined) {
    const targetItem = orderedMessages.find((item) => item.message.id === requestedReplyTo);
    if (requestedReplyTo === rootItem?.message.id || targetItem !== undefined) {
      initialReplyToMessageId = requestedReplyTo;
      if (!replyToOptions.some((option) => option.value === requestedReplyTo)) {
        replyToOptions.push({
          value: requestedReplyTo,
          label:
            requestedReplyTo === rootItem?.message.id
              ? `Root: ${plainPreview(rootContent ?? opaqueContentView(effectiveProtection, "metadata"))}`
              : `${previews.get(requestedReplyTo) ?? "Message"} (${formatUtcTimestamp(targetItem!.message.createdAt)})`,
        });
      }
    }
  }
  const threadPath = `/messages/threads/${encodeURIComponent(thread.id)}`;
  const replyHref = (messageId: string): string => {
    const params = new URLSearchParams();
    for (const cursorValue of stack) params.append("cursor", cursorValue);
    params.set("replyTo", messageId);
    return `${threadPath}?${params.toString()}#reply-form`;
  };
  function replyParentLabel(replyToMessageId: string | undefined, orphan: boolean): string | null {
    if (replyToMessageId === undefined) return null;
    if (replyToMessageId === thread.rootMessageId) return "the root message";
    if (orphan) return "an earlier message (not on this page)";
    return previews.get(replyToMessageId) ?? "an earlier message";
  }
  const nextHref = nextCursorHref(threadPath, stack, messagesResult.nextCursor);
  const previousHref = previousCursorHref(threadPath, stack);
  const sourceApp = rootItem?.message.sourceApp ?? orderedMessages[0]?.message.sourceApp ?? "app";

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav back />
        <p className="message-back">
          {thread.groupId ? (
            <Link href={`/messages/${encodeURIComponent(thread.groupId)}`}>
              ← Back to conversation
            </Link>
          ) : (
            <Link href="/messages/inbox">← Back to inbox</Link>
          )}
        </p>
        <header className="message-section">
          <h1>{threadView.displayName}</h1>
          <p className="message-meta-line">
            <span className="badge badge-guest">
              {protectionLabel(effectiveProtection)}
            </span>{" "}
            created {threadView.createdAtLabel} · root{" "}
            <code>{thread.rootMessageId.slice(0, 8)}</code>
          </p>
          {thread.groupId ? (
            <p className="message-help">
              Group-bound thread: replies inherit the conversation&apos;s protection and live
              membership. Flat replies only; no nested threads.
            </p>
          ) : (
            <p className="message-help">
              Standalone thread on a group-less root: explicit managed or plaintext protection
              matching the root; flat replies only.
            </p>
          )}
          {rootIsGroupLessE2ee ? (
            <p className="message-error">End-to-end encryption is not supported for standalone threads.</p>
          ) : null}
        </header>

        <section className="message-section" aria-labelledby="root-heading">
          <h2 id="root-heading">Root message</h2>
          {rootItem && rootContent ? (
            <article className="message-detail-card">
              <p className="message-meta">
                <span className="message-sender">
                  {toConversationMessageRowView(rootItem, labels, { content: rootContent }).senderLabel}
                </span>
                <span className="badge badge-guest">{protectionLabel(rootContent.protection)}</span>
                <span className="message-meta-line">
                  {formatUtcTimestamp(rootItem.message.createdAt)}
                </span>
              </p>
              {rootContent.state === "e2ee" && rootContent.contentEnvelope && thread.groupId ? (
                <E2eeMessageContent
                  envelope={rootContent.contentEnvelope}
                  sourceApp={rootItem.message.sourceApp}
                  groupId={thread.groupId}
                  viewerAuthSub={user.sub}
                  ownWrap={ownWrap}
                />
              ) : rootContent.state === "decoded" ? (
                <>
                  <h3>{rootContent.subject}</h3>
                  <div className="message-body">{rootContent.body}</div>
                </>
              ) : (
                <p className="message-notice">
                  Root message content is unavailable; replies remain readable if present.
                </p>
              )}
            </article>
          ) : (
            <p className="message-notice">
              Root message unavailable (it may have been purged). The thread retains its opaque root
              identifier and any surviving replies remain readable using thread protection derivation.
            </p>
          )}
        </section>

        <section className="message-section" aria-labelledby="replies-heading">
          <h2 id="replies-heading">Replies</h2>
          {replyRows.length === 0 ? (
            <p className="message-empty">No replies yet.</p>
          ) : (
            <ul className="message-list">
              {replyRows.map(({ item, content, view: row, depth, flattened, orphan }) => (
                <li
                  key={item.message.id}
                  className={`message-card thread-reply thread-reply-depth-${depth}`}
                  data-depth={depth}
                  data-flattened={flattened ? "true" : undefined}
                >
                  <article className="message-detail-card">
                    <p className="message-meta">
                      <span className="message-sender">{row.senderLabel}</span>
                      <span className="badge badge-guest">{row.protectionLabel}</span>
                      <span className="message-meta-line">{row.createdAtLabel}</span>
                    </p>
                    {content.state === "e2ee" &&
                    content.contentEnvelope &&
                    item.message.contentProtection === "e2ee" ? (
                      <E2eeMessageContent
                        envelope={content.contentEnvelope}
                        sourceApp={item.message.sourceApp}
                        groupId={item.message.groupId}
                        rootMessageId={thread.rootMessageId}
                        viewerAuthSub={user.sub}
                        ownWrap={ownWrap}
                      />
                    ) : (
                      <>
                        <h3>{row.subject}</h3>
                        <div className="message-body">{row.body}</div>
                      </>
                    )}
                    {replyParentLabel(row.replyToMessageId, orphan) !== null ? (
                      <p className="message-meta-line">
                        Replying to {replyParentLabel(row.replyToMessageId, orphan)}
                      </p>
                    ) : null}
                    {flattened ? (
                      <p className="message-meta-line">
                        Deeper reply shown at the display limit.
                      </p>
                    ) : null}
                    {canPost ? (
                      <p className="message-meta-line">
                        <Link href={replyHref(item.message.id)}>Reply</Link>
                      </p>
                    ) : null}
                  </article>
                </li>
              ))}
            </ul>
          )}
          {(nextHref || previousHref) && (
            <nav className="message-pagination" aria-label="Pagination">
              {previousHref ? <Link href={previousHref}>Previous</Link> : null}
              {nextHref ? <Link href={nextHref}>Next</Link> : null}
            </nav>
          )}
        </section>

        <section className="message-section" aria-labelledby="reply-heading" id="reply-form">
          <h2 id="reply-heading">Reply</h2>
          <SecureMessageForm
            key={initialReplyToMessageId ?? "thread-reply-form"}
            action={sendThreadReplyAction}
            hiddenFields={{ threadId: thread.id }}
            effectiveProtection={effectiveProtection}
            sourceApp={rootItem?.message.sourceApp ?? sourceApp}
            viewerAuthSub={user.sub}
            groupId={thread.groupId}
            rootMessageId={thread.rootMessageId}
            ownWrap={ownWrap}
            submitLabel="Send reply"
            replyToOptions={replyToOptions}
            initialReplyToMessageId={initialReplyToMessageId}
            disabledMessage={
              canPost
                ? undefined
                : rootIsGroupLessE2ee
                  ? "End-to-end encryption is not supported for standalone threads."
                  : "You cannot reply in this thread."
            }
          />
        </section>
      </div>
    </main>
  );
}
