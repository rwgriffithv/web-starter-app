import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  isMessageConfigured,
  listInbox,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import {
  MESSAGE_PAGE_LIMIT,
  inboxHref,
  nextHrefFor,
  normalizeInboxState,
  parseCursorStack,
  previousHrefFor,
  startOverHrefFor,
  topCursor,
} from "../pagination";
import { resolveUserLabels } from "../labels";
import { toInboxListRowView } from "../format";
import { MessageNav } from "../message-nav";
import { INVALID_PAGE_LINK_MESSAGE } from "../error-message";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface InboxPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function PageFrame({
  children,
  active,
}: {
  children: React.ReactNode;
  active?: "inbox";
}) {
  return (
    <main className="page">
      <div className="container message-container">
        <h1>Messages</h1>
        {active ? <MessageNav active={active} /> : null}
        {children}
      </div>
    </main>
  );
}

export default async function MessagesInboxPage({ searchParams }: InboxPageProps) {
  const params = await searchParams;
  const state = normalizeInboxState(params.state);
  const active = "inbox";
  const parsed = parseCursorStack(params.cursor);

  const user = await getCurrentUser();
  if (!user) {
    return (
      <PageFrame>
        <p>Sign in to view your messages.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  if (!isMessageConfigured()) {
    return (
      <PageFrame active={active}>
        <p>Messages are not configured for this deployment.</p>
      </PageFrame>
    );
  }

  if (!parsed.valid) {
    return (
      <PageFrame active={active}>
        <p>{INVALID_PAGE_LINK_MESSAGE}</p>
        <Link href={startOverHrefFor("/messages/inbox", state)}>Start over</Link>
      </PageFrame>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <PageFrame>
        <p>Sign in to view your messages.</p>
        <Link href="/login" className="btn btn-primary">
          Sign in
        </Link>
      </PageFrame>
    );
  }

  const cursor = topCursor(parsed.stack);
  let data;
  try {
    data = await listInbox(token, {
      state,
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <PageFrame active={active}>
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={startOverHrefFor("/messages/inbox", state)}>Start over</Link>
        </PageFrame>
      );
    }
    logMessageFailure("inbox list", error);
    return (
      <PageFrame active={active}>
        <p>Messages are unavailable right now.</p>
        <Link href={inboxHref(state, parsed.stack)}>Reload</Link>
      </PageFrame>
    );
  }

  const subs: string[] = [];
  for (const item of data.items) {
    if (item.message.senderKind === "user" && item.message.senderAuthSub) {
      subs.push(item.message.senderAuthSub);
    }
  }
  const labels = await resolveUserLabels(subs, {
    sub: user.sub,
    username: user.username,
  });
  const rows = data.items.map((item) => toInboxListRowView(item, labels));
  const nextHref = nextHrefFor("/messages/inbox", state, parsed.stack, data.nextCursor);
  const previousHref = previousHrefFor("/messages/inbox", state, parsed.stack);
  const startOverHref = startOverHrefFor("/messages/inbox", state);

  return (
    <PageFrame active={active}>
      <section aria-labelledby="inbox-heading" className="message-section">
        <h2 id="inbox-heading">{state === "archived" ? "Archived" : "Inbox"}</h2>
        <p className="message-help">
          <Link href={inboxHref(state === "archived" ? "active" : "archived")}>
            {state === "archived" ? "Back to inbox" : "View archived messages"}
          </Link>
        </p>
        {rows.length === 0 ? (
          <p className="message-empty">
            {state === "archived" ? "No archived messages." : "No messages."}
          </p>
        ) : (
          <ul className="message-list">
            {rows.map((row) => (
              <li key={row.id} className="message-card">
                <Link href={`/messages/inbox/${row.id}`} className="message-card-link">
                  <span className="message-meta">
                    <span className="message-sender">{row.senderLabel}</span>
                    {row.senderAdmin ? (
                      <span className="badge badge-admin">Admin</span>
                    ) : null}
                    <span className="badge badge-guest">{row.stateLabel}</span>
                  </span>
                  {row.unread ? (
                    <strong className="message-subject">{row.subject}</strong>
                  ) : (
                    <span className="message-subject">{row.subject}</span>
                  )}
                  <span className="message-meta-line">
                    {row.kind} · {row.createdAtLabel}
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
            {parsed.stack.length > 0 ? <Link href={startOverHref}>Start over</Link> : null}
          </nav>
        )}
      </section>
    </PageFrame>
  );
}
