import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getAddress,
  getGroup,
  isMessageConfigured,
  listGroupMembers,
  listGroupMessages,
  logMessageFailure,
  MessageServiceError,
  type GroupReadScope,
  type GroupMembersList,
  type GroupMessagesList,
  type GroupResult,
} from "@/lib/message-client";
import {
  canManageGroup,
  canPostInGroup,
  canViewGroupMembers,
  resolveGroupLabelView,
  resolveThreadLabelView,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { resolveUserLabels } from "../../labels";
import { INVALID_PAGE_LINK_MESSAGE } from "../../error-message";
import {
  MESSAGE_PAGE_LIMIT,
  parseOpaqueCursor,
  queryHref,
} from "../../pagination";
import { MessageNav } from "../../message-nav";
import {
  toConversationMessageRowView,
  toGroupMemberRowView,
  toGroupView,
} from "../../format";
import { MemberManager } from "./member-manager";
import { GroupSettingsForm } from "./group-settings-form";
import { GroupSendForm } from "./group-send-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const GROUPS_PATH = "/messages/groups";

interface GroupDetailPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function PageFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="page">
      <div className="container message-container">
        <h1>Group</h1>
        <MessageNav active="groups" />
        {children}
      </div>
    </main>
  );
}

function readScopeFor(role: "admin" | "guest"): GroupReadScope {
  return role === "admin" ? "all" : "member";
}

export default async function MessageGroupDetailPage({
  params,
  searchParams,
}: GroupDetailPageProps) {
  const { id } = await params;
  const paramsQuery = await searchParams;
  const cursorParsed = parseOpaqueCursor(paramsQuery.cursor);
  const membersCursorParsed = parseOpaqueCursor(paramsQuery.membersCursor);
  const basePath = `${GROUPS_PATH}/${encodeURIComponent(id)}`;

  const user = await getCurrentUser();
  if (!user) {
    return (
      <PageFrame>
        <p>Sign in to view your groups.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  if (!isMessageConfigured()) {
    return (
      <PageFrame>
        <p>Messages are not configured for this deployment.</p>
      </PageFrame>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <PageFrame>
        <p>Sign in to view your groups.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  if (!cursorParsed.valid || !membersCursorParsed.valid) {
    return (
      <PageFrame>
        <p>{INVALID_PAGE_LINK_MESSAGE}</p>
        <Link href={basePath}>Start over</Link>
      </PageFrame>
    );
  }

  const scope = readScopeFor(user.role);
  let groupResult: GroupResult;
  try {
    groupResult = await getGroup(token, scope, id);
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.status === 404 || error.code === "not_found")
    ) {
      return (
        <PageFrame>
          <p>This group is not available.</p>
          <Link href={GROUPS_PATH}>Back to groups</Link>
        </PageFrame>
      );
    }
    logMessageFailure("group detail", error);
    return (
      <PageFrame>
        <p>Groups are unavailable right now.</p>
        <Link href={basePath}>Reload</Link>
      </PageFrame>
    );
  }

  const group = groupResult.group;
  const catalog = getMessageLabelCatalog();
  const labelView = resolveGroupLabelView(group.label, catalog);
  const groupView = toGroupView(group, labelView.displayName);
  const deleted = group.deletedAt !== undefined;
  const canViewMembers = canViewGroupMembers({
    role: user.role,
    membershipRole: group.role,
    memberVisibility: group.memberVisibility,
  });
  const canManage = canManageGroup({
    role: user.role,
    membershipRole: group.role,
    memberVisibility: group.memberVisibility,
    postPolicy: group.postPolicy,
  });
  const canPost = canPostInGroup({
    role: user.role,
    membershipRole: group.role,
    postPolicy: group.postPolicy,
    isActiveMember: group.role !== null,
  });

  let membersData: GroupMembersList | null = null;
  let membersError: string | null = null;
  let directoryHidden = false;
  if (canViewMembers) {
    try {
      membersData = await listGroupMembers(token, scope, id, {
        limit: 50,
        ...(membersCursorParsed.cursor === undefined
          ? {}
          : { cursor: membersCursorParsed.cursor }),
      });
    } catch (error) {
      if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
        return (
          <PageFrame>
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={basePath}>Start over</Link>
          </PageFrame>
        );
      }
      if (
        error instanceof MessageServiceError &&
        error.code === "group_directory_forbidden"
      ) {
        directoryHidden = true;
      } else {
        logMessageFailure("group member list", error);
        membersError = "Members are unavailable right now.";
      }
    }
  }

  let messagesData: GroupMessagesList | null = null;
  let messagesError: string | null = null;
  try {
    messagesData = await listGroupMessages(token, scope, id, {
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursorParsed.cursor === undefined ? {} : { cursor: cursorParsed.cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <PageFrame>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={basePath}>Start over</Link>
        </PageFrame>
      );
    }
    logMessageFailure("group messages", error);
    messagesError = "Messages are unavailable right now.";
  }

  const authSubs: string[] = [];
  for (const item of messagesData?.messages ?? []) {
    if (item.message.senderKind === "user" && item.message.senderAuthSub) {
      authSubs.push(item.message.senderAuthSub);
    }
  }
  for (const member of membersData?.members ?? []) {
    authSubs.push(member.authSub);
  }
  const labels =
    authSubs.length === 0
      ? new Map()
      : await resolveUserLabels(authSubs, {
          sub: user.sub,
          username: user.username,
        });
  const memberRows = (membersData?.members ?? []).map((member) =>
    toGroupMemberRowView(member, labels),
  );
  const messageRows = (messagesData?.messages ?? []).map((item) => {
    const threadLabel = item.thread?.label;
    const threadView = resolveThreadLabelView(threadLabel, catalog);
    return toConversationMessageRowView(item, labels, {
      ...(threadView === null ? {} : { threadDisplayName: threadView.displayName }),
    });
  });

  let canForward = false;
  if (canPost && !deleted) {
    try {
      const addressState = await getAddress(token);
      canForward =
        addressState.address !== null &&
        addressState.address !== "" &&
        addressState.verified &&
        addressState.forwardToEmail;
    } catch (error) {
      logMessageFailure("group forwarding eligibility", error);
    }
  }
  const defaultForward = canForward && (labelView.config?.defaultForwardToEmail ?? false);
  const threadOptions = catalog.threads.map((thread) => ({
    label: thread.label,
    displayName: thread.displayName,
  }));

  const messagesNextHref =
    messagesData?.nextCursor === undefined
      ? null
      : queryHref(basePath, [
          ["cursor", messagesData.nextCursor],
          ["membersCursor", membersCursorParsed.cursor],
        ]);
  const membersNextHref =
    membersData?.nextCursor === undefined
      ? null
      : queryHref(basePath, [
          ["cursor", cursorParsed.cursor],
          ["membersCursor", membersData.nextCursor],
        ]);

  return (
    <PageFrame>
      <p className="message-back">
        <Link href={GROUPS_PATH}>← Back to groups</Link>
      </p>
      <article className="message-detail">
        <h1>{groupView.displayName}</h1>
        <dl className="message-meta-list">
          <dt>Label</dt>
          <dd>
            <span>{groupView.label}</span> <span className="badge badge-guest">{groupView.kindLabel}</span>
          </dd>
          <dt>Posting</dt>
          <dd>{groupView.postPolicyLabel}</dd>
          <dt>Directory</dt>
          <dd>{groupView.memberVisibilityLabel}</dd>
          <dt>Member limit</dt>
          <dd>{groupView.memberLimit}</dd>
          {groupView.memberCount !== undefined ? (
            <>
              <dt>Members</dt>
              <dd>{groupView.memberCount}</dd>
            </>
          ) : null}
          {groupView.roleLabel ? (
            <>
              <dt>Your role</dt>
              <dd>{groupView.roleLabel}</dd>
            </>
          ) : null}
          <dt>Created</dt>
          <dd>{groupView.createdAtLabel}</dd>
          <dt>Updated</dt>
          <dd>{groupView.updatedAtLabel}</dd>
          {groupView.deleted ? (
            <>
              <dt>Deleted</dt>
              <dd>{groupView.deletedAtLabel ?? "Deleted"}</dd>
            </>
          ) : null}
        </dl>
        {groupView.deleted ? (
          <p className="message-notice">This group is deleted; history stays readable and writes are disabled.</p>
        ) : null}
      </article>

      <section className="message-section" aria-labelledby="group-members-heading">
        <h2 id="group-members-heading">Members</h2>
        {directoryHidden ? (
          <p className="message-notice">The member directory is hidden for this group.</p>
        ) : !canViewMembers ? (
          <p className="message-notice">The member directory is hidden for this group.</p>
        ) : membersError ? (
          <p className="message-error">{membersError}</p>
        ) : (
          <>
            {memberRows.length === 0 ? (
              <p className="message-empty">No members listed.</p>
            ) : (
              <ul className="message-detail-list">
                {memberRows.map((member, index) => (
                  <li key={index} className="message-detail-card">
                    <span className="message-sender">{member.displayLabel}</span>{" "}
                    {member.admin ? <span className="badge badge-admin">Admin</span> : null}{" "}
                    {member.username ? <span className="message-meta-line">@{member.username}</span> : null}
                    <div className="message-meta-line">
                      {member.roleLabel ?? "Member"} · added {member.addedAtLabel}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {membersNextHref ? (
              <nav className="message-pagination" aria-label="Member pagination">
                <Link href={membersNextHref}>More members</Link>
              </nav>
            ) : null}
          </>
        )}
      </section>

      {canManage && !deleted ? (
        <>
          <section className="message-section" aria-labelledby="group-manage-heading">
            <h2 id="group-manage-heading">Manage members</h2>
            <MemberManager groupId={group.id} />
          </section>
          <section className="message-section" aria-labelledby="group-settings-heading">
            <h2 id="group-settings-heading">Group settings</h2>
            <GroupSettingsForm
              groupId={group.id}
              postPolicy={group.postPolicy}
              memberLimit={group.memberLimit}
              canDelete
            />
          </section>
        </>
      ) : null}

      <section className="message-section" aria-labelledby="group-messages-heading">
        <h2 id="group-messages-heading">Messages</h2>
        {messagesError ? (
          <p className="message-error">{messagesError}</p>
        ) : messageRows.length === 0 ? (
          <p className="message-empty">No messages in this group.</p>
        ) : (
          <ul className="message-list">
            {messageRows.map((row) => (
              <li key={row.id} className="message-card">
                <div className="message-meta">
                  <span className="message-sender">{row.senderLabel}</span>
                  {row.senderAdmin ? <span className="badge badge-admin">Admin</span> : null}
                  {row.stateLabel ? (
                    <span className="badge badge-guest">{row.stateLabel}</span>
                  ) : null}
                  <span className="message-meta-line">{row.kind}</span>
                </div>
                {row.unread ? (
                  <strong className="message-subject">{row.subject}</strong>
                ) : (
                  <span className="message-subject">{row.subject}</span>
                )}
                <div className="message-body">{row.body}</div>
                <span className="message-meta-line">{row.createdAtLabel}</span>
                {row.threadId ? (
                  <p className="message-meta-line">
                    <Link href={`/messages/threads/${encodeURIComponent(row.threadId)}`}>
                      Thread: {row.threadDisplayName ?? "Thread"}
                    </Link>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {(messagesNextHref || cursorParsed.cursor) && (
          <nav className="message-pagination" aria-label="Message pagination">
            {messagesNextHref ? <Link href={messagesNextHref}>Next</Link> : null}
            {cursorParsed.cursor ? <Link href={basePath}>Start over</Link> : null}
          </nav>
        )}
      </section>

      {canPost && !deleted ? (
        <section className="message-section" aria-labelledby="group-send-heading">
          <h2 id="group-send-heading">Send to group</h2>
          <GroupSendForm
            groupId={group.id}
            threadOptions={threadOptions}
            initialIdempotencyKey={randomUUID()}
            canForward={canForward}
            defaultForwardToEmail={defaultForward}
          />
        </section>
      ) : !deleted && group.role !== null && group.postPolicy === "owners" && group.role !== "owner" ? (
        <section className="message-section" aria-labelledby="group-readonly-heading">
          <h2 id="group-readonly-heading">Posting</h2>
          <p className="message-notice">Only group owners can post in this group.</p>
        </section>
      ) : null}
    </PageFrame>
  );
}
