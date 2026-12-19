import type { Metadata } from "next";
import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  getAddress,
  getGroup,
  getThread,
  isMessageConfigured,
  listGroupMembers,
  listThreadMessages,
  listThreadParticipants,
  logMessageFailure,
  MessageServiceError,
  type GroupReadScope,
  type GroupResult,
  type GroupMembersList,
  type ThreadMessagesList,
  type ThreadParticipantsList,
  type ThreadResult,
} from "@/lib/message-client";
import {
  canViewGroupMembers,
  resolveGroupLabelView,
  resolveThreadLabelView,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { resolveUserLabels } from "../../labels";
import { INVALID_PAGE_LINK_MESSAGE } from "../../error-message";
import { MESSAGE_PAGE_LIMIT, parseOpaqueCursor, queryHref } from "../../pagination";
import { MessageNav } from "../../message-nav";
import {
  toConversationMessageRowView,
  toThreadParticipantRowView,
  toThreadView,
} from "../../format";
import { ThreadReplyForm, type ReplyCandidate } from "./reply-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const PARTICIPANT_PAGE_LIMIT = 200;
// Service settings cap standalone participants at min(max_group_batch_recipients,
// max_sync_recipients) <= 10,000, so at most 50 pages of 200 can exist.
const PARTICIPANT_SCAN_MAX_PAGES = 50;

interface ThreadPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function singleQuery(raw: string | string[] | undefined): string | undefined {
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

function isVisibleRef(value: string): boolean {
  if (value.length < 1 || value.length > 128) return false;
  return Array.from(value).every((ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch));
}

function readScopeFor(role: "admin" | "guest"): GroupReadScope {
  return role === "admin" ? "all" : "member";
}

export default async function ThreadPage({ params, searchParams }: ThreadPageProps) {
  const { id } = await params;
  const query = await searchParams;
  const basePath = `/messages/threads/${encodeURIComponent(id)}`;
  const cursorParsed = parseOpaqueCursor(query.cursor);
  const participantsCursorParsed = parseOpaqueCursor(query.participantsCursor);
  const rawReplyTo = singleQuery(query.replyTo);

  const frame = (children: React.ReactNode, active: "inbox" | "groups" = "inbox") => (
    <main className="page">
      <div className="container message-container">
        <h1>Thread</h1>
        <MessageNav active={active} />
        {children}
      </div>
    </main>
  );

  const user = await getCurrentUser();
  if (!user) {
    return frame(
      <>
        <p>Sign in to view threads.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </>,
    );
  }

  if (!isMessageConfigured()) {
    return frame(<p>Messages are not configured for this deployment.</p>);
  }

  const token = await getSessionToken();
  if (!token) {
    return frame(
      <>
        <p>Sign in to view threads.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </>,
    );
  }

  if (!cursorParsed.valid || !participantsCursorParsed.valid) {
    return frame(
      <>
        <p>{INVALID_PAGE_LINK_MESSAGE}</p>
        <Link href={basePath}>Start over</Link>
      </>,
    );
  }

  const scope = readScopeFor(user.role);
  let threadResult: ThreadResult;
  try {
    threadResult = await getThread(token, scope, id);
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.status === 404 || error.code === "not_found")
    ) {
      return frame(
        <>
          <p>This thread is not available.</p>
          <Link href="/messages">Back to inbox</Link>
        </>,
      );
    }
    logMessageFailure("thread detail", error);
    return frame(
      <>
        <p>Threads are unavailable right now.</p>
        <Link href={basePath}>Reload</Link>
      </>,
    );
  }

  const thread = threadResult.thread;
  const catalog = getMessageLabelCatalog();
  const labelResolution = resolveThreadLabelView(thread.label, catalog);
  const threadView = toThreadView(thread, labelResolution?.displayName ?? null);
  const threadLabelConfig = thread.label
    ? catalog.threads.find((item) => item.label === thread.label)
    : undefined;

  let group: GroupResult["group"] | null = null;
  if (thread.groupId) {
    try {
      group = (await getGroup(token, scope, thread.groupId)).group;
    } catch (error) {
      logMessageFailure("thread group metadata", error);
      group = null;
    }
  }
  const groupDisplayName = group
    ? resolveGroupLabelView(group.label, catalog).displayName
    : undefined;

  let messagesData: ThreadMessagesList | null = null;
  let messagesError: string | null = null;
  try {
    messagesData = await listThreadMessages(token, scope, id, {
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursorParsed.cursor === undefined ? {} : { cursor: cursorParsed.cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return frame(
        <>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={basePath}>Start over</Link>
        </>,
      );
    }
    logMessageFailure("thread messages", error);
    messagesError = "Thread messages are unavailable right now.";
  }

  let participantsData: ThreadParticipantsList | null = null;
  let participantsError: string | null = null;
  let membersData: GroupMembersList | null = null;
  let membersError: string | null = null;
  const standalone = thread.groupId === undefined;

  if (standalone) {
    try {
      participantsData = await listThreadParticipants(token, scope, id, {
        limit: PARTICIPANT_PAGE_LIMIT,
        ...(participantsCursorParsed.cursor === undefined
          ? {}
          : { cursor: participantsCursorParsed.cursor }),
      });
    } catch (error) {
      if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
        return frame(
          <>
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={basePath}>Start over</Link>
          </>,
        );
      }
      logMessageFailure("thread participants", error);
      participantsError = "Participants are unavailable right now.";
    }
  } else if (
    group &&
    canViewGroupMembers({
      role: user.role,
      membershipRole: group.role,
      memberVisibility: group.memberVisibility,
    })
  ) {
    try {
      membersData = await listGroupMembers(token, scope, group.id, { limit: 200 });
    } catch (error) {
      logMessageFailure("thread group members", error);
      membersError = "Group members are unavailable right now.";
    }
  }

  let standaloneCanReply = false;
  if (standalone && participantsData !== null) {
    if (participantsData.participants.some((participant) => participant.authSub === user.sub)) {
      standaloneCanReply = true;
    } else {
      // The displayed directory page may be any page and may not contain the
      // viewer; scan the bounded participant set from the beginning so reply
      // eligibility never depends on which page is loaded.
      let scanFromStart = participantsCursorParsed.cursor !== undefined;
      let scanCursor: string | undefined = scanFromStart
        ? undefined
        : participantsData.nextCursor;
      let pagesScanned = scanFromStart ? 0 : 1;
      while (
        pagesScanned < PARTICIPANT_SCAN_MAX_PAGES &&
        (scanFromStart || scanCursor !== undefined)
      ) {
        try {
          const page = await listThreadParticipants(token, scope, id, {
            limit: PARTICIPANT_PAGE_LIMIT,
            ...(scanCursor === undefined ? {} : { cursor: scanCursor }),
          });
          scanFromStart = false;
          pagesScanned += 1;
          if (page.participants.some((participant) => participant.authSub === user.sub)) {
            standaloneCanReply = true;
            break;
          }
          scanCursor = page.nextCursor;
        } catch (error) {
          if (!(error instanceof MessageServiceError && error.code === "invalid_cursor")) {
            logMessageFailure("thread participant membership", error);
          }
          break;
        }
      }
    }
  }

  const authSubs: string[] = [];
  for (const item of messagesData?.messages ?? []) {
    if (item.message.senderKind === "user" && item.message.senderAuthSub) {
      authSubs.push(item.message.senderAuthSub);
    }
  }
  for (const participant of participantsData?.participants ?? []) {
    authSubs.push(participant.authSub);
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

  const visibleParents = new Map<string, string>();
  for (const item of messagesData?.messages ?? []) {
    visibleParents.set(item.message.id, item.message.subject);
  }
  const acceptedReplyTo =
    rawReplyTo && isVisibleRef(rawReplyTo) && visibleParents.has(rawReplyTo)
      ? rawReplyTo
      : undefined;
  const replyToSubject =
    acceptedReplyTo === undefined ? undefined : visibleParents.get(acceptedReplyTo);

  const messageRows = (messagesData?.messages ?? []).map((item) => {
    const threadLabel = item.thread?.label;
    const itemLabel = resolveThreadLabelView(threadLabel, catalog);
    return toConversationMessageRowView(item, labels, {
      threadDisplayName: itemLabel?.displayName ?? threadView.displayName,
      visibleParents,
    });
  });

  const canReply = standalone
    ? standaloneCanReply
    : group !== null &&
      group.deletedAt === undefined &&
      group.role !== null &&
      (group.postPolicy === "members" || group.role === "owner");

  const participantRows = (participantsData?.participants ?? []).map((participant) =>
    toThreadParticipantRowView(participant, labels),
  );

  const candidateMap = new Map<string, ReplyCandidate>();
  const addCandidate = (authSub: string) => {
    if (authSub === user.sub) return;
    const entry = labels.get(authSub);
    if (!entry?.username) return;
    if (candidateMap.has(entry.username)) return;
    candidateMap.set(entry.username, {
      username: entry.username,
      label: `${entry.label} (@${entry.username})`,
    });
  };
  for (const member of membersData?.members ?? []) addCandidate(member.authSub);
  for (const participant of participantsData?.participants ?? []) {
    addCandidate(participant.authSub);
  }
  const candidates = [...candidateMap.values()].sort((left, right) =>
    left.label.localeCompare(right.label),
  );

  let canForward = false;
  if (canReply) {
    try {
      const addressState = await getAddress(token);
      canForward =
        addressState.address !== null &&
        addressState.address !== "" &&
        addressState.verified &&
        addressState.forwardToEmail;
    } catch (error) {
      logMessageFailure("thread forwarding eligibility", error);
    }
  }
  const defaultForward =
    canForward && (threadLabelConfig?.defaultForwardToEmail ?? false);

  const nextMessagesHref =
    messagesData?.nextCursor === undefined
      ? null
      : queryHref(basePath, [
          ["cursor", messagesData.nextCursor],
          ["participantsCursor", participantsCursorParsed.cursor],
        ]);
  const nextParticipantsHref =
    participantsData?.nextCursor === undefined
      ? null
      : queryHref(basePath, [
          ["cursor", cursorParsed.cursor],
          ["participantsCursor", participantsData.nextCursor],
        ]);
  const backHref =
    thread.groupId === undefined
      ? "/messages"
      : `/messages/groups/${encodeURIComponent(thread.groupId)}`;

  return (
    <main className="page">
      <div className="container message-container">
        <MessageNav active={thread.groupId === undefined ? "inbox" : "groups"} />
        <p className="message-back">
          <Link href={backHref}>
            ← Back to {thread.groupId === undefined ? "inbox" : "group"}
          </Link>
        </p>
        <article className="message-detail">
          <h1>{threadView.displayName}</h1>
          <dl className="message-meta-list">
            <dt>Type</dt>
            <dd>{thread.groupId === undefined ? "Standalone thread" : "Group thread"}</dd>
            {thread.label ? (
              <>
                <dt>Label</dt>
                <dd>
                  <span>{thread.label}</span> · {threadView.displayName}
                </dd>
              </>
            ) : null}
            {thread.groupId ? (
              <>
                <dt>Group</dt>
                <dd>
                  {group ? (
                    <Link href={backHref}>{groupDisplayName}</Link>
                  ) : (
                    <Link href={backHref}>View group</Link>
                  )}
                </dd>
              </>
            ) : null}
            <dt>Created</dt>
            <dd>{threadView.createdAtLabel}</dd>
            <dt>Updated</dt>
            <dd>{threadView.updatedAtLabel}</dd>
          </dl>
        </article>

        <section className="message-section" aria-labelledby="thread-messages-heading">
          <h2 id="thread-messages-heading">Messages</h2>
          {messagesError ? (
            <p className="message-error">{messagesError}</p>
          ) : messageRows.length === 0 ? (
            <p className="message-empty">No visible messages in this thread.</p>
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
                  <div className="message-meta-line">{row.createdAtLabel}</div>
                  {row.parentReference ? (
                    <p className="message-meta-line">In reply to: {row.parentReference}</p>
                  ) : row.parentHidden ? (
                    <p className="message-meta-line">In reply to an earlier message</p>
                  ) : null}
                  {canReply ? (
                    <p className="message-meta-line">
                      <Link
                        href={queryHref(basePath, [
                          ["replyTo", row.id],
                          ["cursor", cursorParsed.cursor],
                          ["participantsCursor", participantsCursorParsed.cursor],
                        ])}
                      >
                        Reply to this message
                      </Link>
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {(nextMessagesHref || cursorParsed.cursor) && (
            <nav className="message-pagination" aria-label="Message pagination">
              {nextMessagesHref ? <Link href={nextMessagesHref}>Next</Link> : null}
              {cursorParsed.cursor ? <Link href={basePath}>Start over</Link> : null}
            </nav>
          )}
        </section>

        {standalone ? (
          <section className="message-section" aria-labelledby="thread-participants-heading">
            <h2 id="thread-participants-heading">Participants</h2>
            {participantsError ? (
              <p className="message-error">{participantsError}</p>
            ) : participantRows.length === 0 ? (
              <p className="message-empty">No participants listed.</p>
            ) : (
              <ul className="message-detail-list">
                {participantRows.map((participant, index) => (
                  <li key={index} className="message-detail-card">
                    <span className="message-sender">{participant.displayLabel}</span>{" "}
                    {participant.admin ? <span className="badge badge-admin">Admin</span> : null}{" "}
                    {participant.username ? (
                      <span className="message-meta-line">@{participant.username}</span>
                    ) : null}
                    <div className="message-meta-line">added {participant.addedAtLabel}</div>
                  </li>
                ))}
              </ul>
            )}
            {nextParticipantsHref ? (
              <nav className="message-pagination" aria-label="Participant pagination">
                <Link href={nextParticipantsHref}>More participants</Link>
              </nav>
            ) : null}
          </section>
        ) : membersError ? (
          <section className="message-section" aria-labelledby="thread-members-heading">
            <h2 id="thread-members-heading">Group members</h2>
            <p className="message-error">{membersError}</p>
          </section>
        ) : null}

        <section className="message-section" aria-labelledby="thread-reply-heading">
          <h2 id="thread-reply-heading">Reply</h2>
          {canReply ? (
            <ThreadReplyForm
              key={acceptedReplyTo ?? "root"}
              threadId={thread.id}
              initialIdempotencyKey={randomUUID()}
              candidates={candidates}
              canForward={canForward}
              defaultForwardToEmail={defaultForward}
              {...(acceptedReplyTo === undefined
                ? {}
                : { replyToMessageId: acceptedReplyTo })}
              {...(replyToSubject === undefined ? {} : { replyToSubject })}
            />
          ) : (
            <p className="message-notice">
              {standalone
                ? "Only thread participants can reply in this thread."
                : "You cannot reply in this thread."}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
