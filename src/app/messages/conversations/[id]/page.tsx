import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  listGroupMessages,
  listGroupMembers,
  logMessageFailure,
  MessageServiceError,
  type GroupMember,
  type MessageListItem,
} from "@/lib/message-client";
import {
  getMessageLabelCatalog,
  getMessageGroupNonAdminCap,
} from "@/lib/message-labels";
import {
  canPostInGroup,
  canViewGroupMembers,
  resolveThreadLabelView,
} from "@/lib/message-groups";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import {
  decodeMessageForServerView,
  getConversationForViewer,
  listAllGroupMembers,
  messageSourceApp,
  toClientWrap,
} from "@/lib/message-server";
import { resolveUserLabels } from "../../labels";
import {
  decodedContentView,
  opaqueContentView,
  toConversationMessageRowView,
  toGroupMemberRowView,
  toGroupView,
  type MessageContentView,
} from "../../format";
import { MessageNav } from "../../message-nav";
import {
  INVALID_PAGE_LINK_MESSAGE,
  messageActionErrorMessage,
} from "../../error-message";
import {
  nextCursorHref,
  parseCursorStack,
  previousCursorHref,
  topCursor,
} from "../../pagination";
import { SecureMessageForm } from "../../crypto/secure-message-form";
import { E2eeMessageContent } from "../../crypto/e2ee-message-content";
import { E2eeGroupSetup } from "../../crypto/e2ee-group-setup";
import { ActionForm } from "../../action-form";
import {
  addConversationMembersAction,
  deleteConversationAction,
  removeConversationMembersAction,
  sendConversationMessageAction,
  setConversationMemberRoleAction,
  updateConversationSettingsAction,
} from "../actions";
import { createThreadAction } from "../../threads/actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

interface ConversationDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

function safeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "") return null;
    return raw;
  } catch {
    return null;
  }
}

export default async function ConversationDetailPage({
  params,
  searchParams,
}: ConversationDetailPageProps) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversation</h1>
          <p>Sign in to view this conversation.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }
  let access;
  try {
    access = await getConversationForViewer(token, user, id);
  } catch (error) {
    logMessageFailure("conversation access", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversation</h1>
          <p>This conversation is unavailable right now.</p>
          <Link href="/messages/conversations">Back to conversations</Link>
        </div>
      </main>
    );
  }
  if (access === null) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversation not found</h1>
          <p>This conversation is not available.</p>
          <Link href="/messages/conversations">Back to conversations</Link>
        </div>
      </main>
    );
  }
  const { group, mode, membershipRole, readScope } = access;
  const catalog = getMessageLabelCatalog();
  const parsedStack = parseCursorStack(query.cursor);
  if (!parsedStack.valid) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversation</h1>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={`/messages/conversations/${encodeURIComponent(group.id)}`}>
            Start over
          </Link>
        </div>
      </main>
    );
  }
  const cursor = topCursor(parsedStack.stack);
  let messagesResult;
  try {
    messagesResult = await listGroupMessages(token, readScope, group.id, {
      limit: 50,
      includeContent: true,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Conversation</h1>
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={`/messages/conversations/${encodeURIComponent(group.id)}`}>
              Start over
            </Link>
          </div>
        </main>
      );
    }
    logMessageFailure("conversation messages", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversation</h1>
          <p>{messageActionErrorMessage(error)}</p>
        </div>
      </main>
    );
  }

  const members: GroupMember[] = [];
  const showMembers =
    canViewGroupMembers({
      role: user.role,
      membershipRole,
      memberVisibility: group.memberVisibility,
    }) && mode !== "none";
  if (showMembers) {
    try {
      let memberCursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const result = await listGroupMembers(token, readScope, group.id, {
          limit: 200,
          ...(memberCursor === undefined ? {} : { cursor: memberCursor }),
        });
        members.push(...result.members);
        if (result.nextCursor === undefined) break;
        memberCursor = result.nextCursor;
      }
    } catch (error) {
      logMessageFailure("conversation members", error);
    }
  }

  const e2ee = group.contentProtection === "e2ee";
  let ownWrap = null;
  if (e2ee && membershipRole !== null) {
    try {
      ownWrap = toClientWrap(
        getOwnCryptoGroupWrap({ authSub: user.sub, groupId: group.id, activeMember: true }),
      );
    } catch (error) {
      logMessageFailure("conversation own wrap", error);
    }
  }
  let coverageComplete = !e2ee;
  if (e2ee) {
    try {
      const roster = await listAllGroupMembers(token, readScope, group.id);
      coverageComplete = getCryptoGroupWrapCoverage(group.id, roster).complete;
    } catch (error) {
      logMessageFailure("conversation wrap coverage", error);
      coverageComplete = false;
    }
  }

  const subs: string[] = [];
  for (const item of messagesResult.messages) {
    if (item.message.senderAuthSub) subs.push(item.message.senderAuthSub);
  }
  for (const member of members) subs.push(member.authSub);
  const labels = await resolveUserLabels(subs, { sub: user.sub, username: user.username });

  const decodedItems: Array<{
    item: MessageListItem;
    view: ReturnType<typeof toConversationMessageRowView>;
    content: MessageContentView;
    rootMessageId?: string;
  }> = [];
  for (const item of messagesResult.messages) {
    const message = item.message;
    const rootMessageId =
      message.threadId === undefined ? undefined : item.thread?.rootMessageId;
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
    const threadDisplayName =
      item.thread?.label === undefined
        ? undefined
        : resolveThreadLabelView(item.thread.label, catalog)?.displayName;
    const view = toConversationMessageRowView(item, labels, {
      ...(threadDisplayName === undefined ? {} : { threadDisplayName }),
      content,
    });
    decodedItems.push({
      item,
      view,
      content,
      ...(rootMessageId === undefined ? {} : { rootMessageId }),
    });
  }

  const view = toGroupView(group, group.displayName);
  const deleted = group.deletedAt !== undefined;
  const canPost =
    !deleted &&
    membershipRole !== null &&
    canPostInGroup({
      role: user.role,
      membershipRole,
      postPolicy: group.postPolicy,
      isActiveMember: membershipRole !== null,
    });
  const oneMemberDirect = group.kind === "direct" && (group.memberCount ?? members.length) <= 1;
  let sendDisabled: string | undefined;
  if (mode === "admin_read_only") {
    sendDisabled = "Admin read-only view: you are not a member of this conversation.";
  } else if (deleted) {
    sendDisabled = "This conversation has been deleted and is read-only.";
  } else if (membershipRole === null) {
    sendDisabled = "Only conversation members can send messages.";
  } else if (!canPost) {
    sendDisabled = "Only conversation owners can post in this conversation.";
  } else if (oneMemberDirect) {
    sendDisabled = "This direct conversation has no recipients.";
  } else if (e2ee && ownWrap === null) {
    sendDisabled = "Your conversation key is missing on this account; repair or restore encryption first.";
  } else if (e2ee && !coverageComplete) {
    sendDisabled = "Finish encryption setup before sending messages.";
  }
  const stack = parsedStack.stack;
  const nextHref = nextCursorHref(
    `/messages/conversations/${encodeURIComponent(group.id)}`,
    stack,
    messagesResult.nextCursor,
  );
  const previousHref = previousCursorHref(
    `/messages/conversations/${encodeURIComponent(group.id)}`,
    stack,
  );
  const canReplyInThread = canPost && !oneMemberDirect && sendDisabled === undefined;
  const threadLabels = catalog.threads.map((thread) => ({
    label: thread.label,
    displayName: thread.displayName,
  }));

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav active="conversations" />
        <p className="message-back">
          <Link href="/messages/conversations">← Back to conversations</Link>
        </p>
        <header className="message-section">
          <h1>{view.displayName}</h1>
          <p className="message-meta-line">
            <span className="badge badge-guest">{view.protectionLabel}</span>{" "}
            <span className="badge badge-guest">{view.kindLabel}</span>
            {view.deleted ? <span className="badge badge-guest">Deleted</span> : null}{" "}
            {view.roleLabel ? <span>{view.roleLabel}</span> : <span>Admin read-only</span>} ·{" "}
            {view.postPolicyLabel} · {view.memberVisibilityLabel} · created {view.createdAtLabel}
          </p>
          {mode === "admin_read_only" ? (
            <p className="message-notice">
              Admin read-only view: you can read this conversation and its posts, including managed
              and plaintext content. End-to-end encrypted messages remain opaque ciphertext without a
              member wrap. You cannot post, manage members, or change settings.
            </p>
          ) : null}
          {deleted ? (
            <p className="message-notice">This conversation has been deleted; writes are disabled.</p>
          ) : null}
          {e2ee ? (
            <p className="message-notice">
              End-to-end encrypted conversation: membership is fixed, messages are decrypted only in
              a member browser with an encryption identity and key wrap.
            </p>
          ) : null}
        </header>

        {e2ee && mode !== "admin_read_only" && !deleted ? (
          <E2eeGroupSetup
            groupId={group.id}
            viewerAuthSub={user.sub}
            isOwner={membershipRole === "owner"}
            coverageComplete={coverageComplete}
            ownWrap={ownWrap}
            autoStart={query.setup === "1"}
          />
        ) : null}

        <section className="message-section" aria-labelledby="timeline-heading">
          <h2 id="timeline-heading">Messages</h2>
          {decodedItems.length === 0 ? (
            <p className="message-empty">No messages yet.</p>
          ) : (
            <ul className="message-list">
              {decodedItems.map(({ item, view: row, content, rootMessageId }) => {
                const message = item.message;
                const link = safeHttpUrl(content.actionUrl);
                const threadId = item.thread?.id ?? message.threadId;
                const threadSummary = item.thread;
                return (
                  <li key={message.id} className="message-card">
                    <article className="message-detail-card">
                      <p className="message-meta">
                        <span className="message-sender">{row.senderLabel}</span>
                        <span className="badge badge-guest">{row.protectionLabel}</span>
                        <span className="message-meta-line">{row.createdAtLabel}</span>
                      </p>
                      {row.contentState === "e2ee" &&
                      content.contentEnvelope &&
                      message.contentProtection === "e2ee" ? (
                        mode === "admin_read_only" ? (
                          <p className="message-notice">
                            End-to-end encrypted message — ciphertext only for non-member admins.
                          </p>
                        ) : (
                          <E2eeMessageContent
                            envelope={content.contentEnvelope}
                            sourceApp={message.sourceApp}
                            groupId={message.groupId}
                            {...(rootMessageId === undefined ? {} : { rootMessageId })}
                            viewerAuthSub={user.sub}
                            ownWrap={ownWrap}
                          />
                        )
                      ) : (
                        <>
                          <h3>{row.subject}</h3>
                          <div className="message-body">{row.body}</div>
                          {link ? (
                            <p>
                              <a href={link} rel="noopener noreferrer" target="_blank">
                                Open link
                              </a>
                            </p>
                          ) : null}
                          {row.dataJson ? <pre className="message-data">{row.dataJson}</pre> : null}
                        </>
                      )}
                      {threadId ? (
                        <p>
                          <Link href={`/messages/threads/${encodeURIComponent(threadId)}`}>
                            View thread
                            {threadSummary?.replyCount !== undefined
                              ? ` (${threadSummary.replyCount} replies)`
                              : ""}
                          </Link>
                        </p>
                      ) : canReplyInThread ? (
                        <details>
                          <summary>Reply in thread</summary>
                          <SecureMessageForm
                            action={createThreadAction}
                            hiddenFields={{
                              rootMessageId: message.id,
                              surface: "conversation",
                              reference: group.id,
                            }}
                            effectiveProtection={group.contentProtection}
                            sourceApp={messageSourceApp()}
                            viewerAuthSub={user.sub}
                            groupId={group.id}
                            rootMessageId={message.id}
                            ownWrap={ownWrap}
                            submitLabel="Post first thread reply"
                            showThreadLabel
                            threadLabels={threadLabels}
                          />
                        </details>
                      ) : null}
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
          {(nextHref || previousHref) && (
            <nav className="message-pagination" aria-label="Pagination">
              {previousHref ? <Link href={previousHref}>Previous</Link> : null}
              {nextHref ? <Link href={nextHref}>Next</Link> : null}
            </nav>
          )}
        </section>

        <section className="message-section" aria-labelledby="send-heading">
          <h2 id="send-heading">Send a message</h2>
          <SecureMessageForm
            action={sendConversationMessageAction}
            hiddenFields={{ groupId: group.id }}
            effectiveProtection={group.contentProtection}
            sourceApp={messageSourceApp()}
            viewerAuthSub={user.sub}
            groupId={group.id}
            ownWrap={ownWrap}
            submitLabel="Send message"
            disabledMessage={sendDisabled}
          />
        </section>

        <section className="message-section" aria-labelledby="members-heading">
          <h2 id="members-heading">Members</h2>
          {deleted ? (
            <p className="message-help">Deleted conversations may retain readable history.</p>
          ) : null}
          {e2ee ? (
            <p className="message-notice">
              Encrypted conversation membership is fixed. Deleted auth accounts remain on the
              immutable roster as inert entries; an absent sole owner can leave the conversation
              read-only. Operator recovery requires a documented manual SQL change or destructive
              message reset.
            </p>
          ) : null}
          {showMembers ? (
            members.length === 0 ? (
              <p className="message-empty">No member directory entries are available.</p>
            ) : (
              <ul className="message-detail-list">
                {members.map((member) => {
                  const row = toGroupMemberRowView(member, labels);
                  return (
                    <li key={member.authSub} className="message-detail-card">
                      <span className="message-sender">{row.displayLabel}</span>{" "}
                      {row.username ? <span>@{row.username}</span> : null}{" "}
                      <span className="badge badge-guest">{row.roleLabel}</span>{" "}
                      <span className="message-meta-line">joined {row.addedAtLabel}</span>
                    </li>
                  );
                })}
              </ul>
            )
          ) : (
            <p className="message-help">This conversation&apos;s member directory is hidden.</p>
          )}
        </section>

        {membershipRole === "owner" && !deleted ? (
          <section className="message-section" aria-labelledby="manage-heading">
            <h2 id="manage-heading">Conversation settings</h2>
            <h3>Name</h3>
            <ActionForm action={updateConversationSettingsAction} submitLabel="Save name">
              <input type="hidden" name="groupId" value={group.id} />
              <div className="form-group">
                <label htmlFor="conversation-rename">Conversation name</label>
                <input
                  id="conversation-rename"
                  name="displayName"
                  type="text"
                  defaultValue={group.displayName}
                />
                {group.kind === "direct" ? (
                  <p className="message-help">
                    Clear this field to restore the computed direct conversation default.
                  </p>
                ) : (
                  <p className="message-help">A name is required for general conversations.</p>
                )}
              </div>
            </ActionForm>
            <h3>Policy</h3>
            <ActionForm
              action={updateConversationSettingsAction}
              submitLabel="Save policy"
              variant="outline"
            >
              <input type="hidden" name="groupId" value={group.id} />
              <div className="form-group">
                <label htmlFor="conversation-post-policy">Posting policy</label>
                <select
                  id="conversation-post-policy"
                  name="postPolicy"
                  defaultValue={group.postPolicy}
                >
                  <option value="members">Any member can post</option>
                  <option value="owners">Owners only</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="conversation-limit">Member limit</label>
                <input
                  id="conversation-limit"
                  name="memberLimit"
                  type="number"
                  min={1}
                  max={Math.min(1_000_000, Math.max(group.memberLimit, getMessageGroupNonAdminCap()))}
                  defaultValue={group.memberLimit}
                />
              </div>
            </ActionForm>
            {e2ee ? (
              <p className="message-notice">
                Adding or removing members is disabled for end-to-end encrypted conversations.
                Roles remain owner-managed metadata with a last-owner guard.
              </p>
            ) : (
              <>
                <h3>Add members</h3>
                <ActionForm
                  action={addConversationMembersAction}
                  submitLabel="Add members"
                  variant="outline"
                >
                  <input type="hidden" name="groupId" value={group.id} />
                  <div className="form-group">
                    <label htmlFor="conversation-add-members">Usernames</label>
                    <textarea id="conversation-add-members" name="usernames" rows={2} />
                  </div>
                </ActionForm>
                <h3>Remove members</h3>
                <ActionForm
                  action={removeConversationMembersAction}
                  submitLabel="Remove members"
                  variant="outline"
                >
                  <input type="hidden" name="groupId" value={group.id} />
                  <div className="form-group">
                    <label htmlFor="conversation-remove-members">Usernames</label>
                    <textarea id="conversation-remove-members" name="usernames" rows={2} />
                  </div>
                </ActionForm>
              </>
            )}
            <h3>Change a member role</h3>
            <ActionForm
              action={setConversationMemberRoleAction}
              submitLabel="Update role"
              variant="outline"
            >
              <input type="hidden" name="groupId" value={group.id} />
              <div className="form-group">
                <label htmlFor="conversation-role-username">Username</label>
                <input id="conversation-role-username" name="username" type="text" required />
              </div>
              <div className="form-group">
                <label htmlFor="conversation-role">Role</label>
                <select id="conversation-role" name="role" defaultValue="owner">
                  <option value="owner">Owner</option>
                  <option value="member">Member</option>
                </select>
              </div>
            </ActionForm>
            <h3>Delete conversation</h3>
            <ActionForm
              action={deleteConversationAction}
              submitLabel="Delete conversation"
              variant="danger"
              className="message-inline-form"
              confirmMessage="Delete this conversation? Members may retain readable history, but writes are disabled."
            >
              <input type="hidden" name="groupId" value={group.id} />
            </ActionForm>
          </section>
        ) : null}
      </div>
    </main>
  );
}
