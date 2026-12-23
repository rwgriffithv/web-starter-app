import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  isMessageConfigured,
  listGroups,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import { getMessageLabelCatalog, getMessageGroupNonAdminCap } from "@/lib/message-labels";
import { resolveGroupLabelView } from "@/lib/message-groups";
import { formatUtcTimestamp, toGroupView } from "../format";
import { MessageNav } from "../message-nav";
import {
  INVALID_PAGE_LINK_MESSAGE,
  messageActionErrorMessage,
} from "../error-message";
import {
  nextCursorHref,
  parseCursorStack,
  previousCursorHref,
  topCursor,
} from "../pagination";
import { CreateConversationForm } from "./create-conversation-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false, follow: false } };

interface ConversationsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ConversationsPage({ searchParams }: ConversationsPageProps) {
  const params = await searchParams;
  const parsedStack = parseCursorStack(params.cursor);
  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversations</h1>
          <p>Sign in to view your conversations.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }
  const token = await getSessionToken();
  if (!token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversations</h1>
          <p>Sign in to view your conversations.</p>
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
          <h1>Conversations</h1>
          <MessageNav active="conversations" />
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }
  if (!parsedStack.valid) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversations</h1>
          <MessageNav active="conversations" />
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href="/messages/conversations">Start over</Link>
        </div>
      </main>
    );
  }
  const cursor = topCursor(parsedStack.stack);
  let result;
  try {
    result = await listGroups(token, {
      scope: "member",
      limit: 20,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Conversations</h1>
            <MessageNav active="conversations" />
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href="/messages/conversations">Start over</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("conversation list", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Conversations</h1>
          <MessageNav active="conversations" />
          <p>{messageActionErrorMessage(error)}</p>
        </div>
      </main>
    );
  }
  const catalog = getMessageLabelCatalog();
  const rows = result.groups.map((group) => ({
    view: toGroupView(group, group.displayName || resolveGroupLabelView(group.label, catalog).displayName),
    raw: group,
  }));
  const stack = parsedStack.stack;
  const nextHref = nextCursorHref("/messages/conversations", stack, result.nextCursor);
  const previousHref = previousCursorHref("/messages/conversations", stack);
  const startOverHref = "/messages/conversations";
  return (
    <main className="page">
      <div className="container message-container">
        <h1>Conversations</h1>
        <MessageNav active="conversations" />
        <p className="message-help">
          New creates a new conversation; open an existing conversation to continue it.
          Duplicate direct conversations with the same participants are separate conversations.
        </p>
        <p>
          <Link href="/messages/new" className="btn btn-primary">
            New conversation
          </Link>
        </p>
        <section className="message-section" aria-labelledby="conversations-heading">
          <h2 id="conversations-heading">Your conversations</h2>
          {rows.length === 0 ? (
            <p className="message-empty">No conversations yet.</p>
          ) : (
            <ul className="message-list">
              {rows.map(({ view, raw }) => (
                <li key={view.id} className="message-card">
                  <Link
                    href={`/messages/conversations/${encodeURIComponent(view.id)}`}
                    className="message-card-link"
                  >
                    <span className="message-meta">
                      <span className="message-sender">{view.displayName}</span>
                      <span className="badge badge-guest">{view.protectionLabel}</span>
                      {view.deleted ? <span className="badge badge-guest">Deleted</span> : null}
                    </span>
                    <span className="message-meta-line">
                      {view.kindLabel} · created {formatUtcTimestamp(raw.createdAt)} ·{" "}
                      {view.roleLabel ?? "Member"}
                      {view.memberCount === undefined ? "" : ` · ${view.memberCount} members`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {(nextHref || previousHref) && (
            <nav className="message-pagination" aria-label="Pagination">
              {previousHref ? <Link href={previousHref}>Previous</Link> : null}
              {nextHref ? <Link href={nextHref}>Next</Link> : null}
              {stack.length > 0 ? <Link href={startOverHref}>Start over</Link> : null}
            </nav>
          )}
        </section>
        <section className="message-section" aria-labelledby="create-conversation-heading">
          <h2 id="create-conversation-heading">Create a general conversation</h2>
          {catalog.groups.length === 0 ? (
            <p className="message-empty">No general conversation labels are configured.</p>
          ) : (
            <CreateConversationForm
              groups={catalog.groups}
              defaultMemberLimit={getMessageGroupNonAdminCap()}
            />
          )}
        </section>
      </div>
    </main>
  );
}
