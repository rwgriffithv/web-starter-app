import type { Metadata } from "next";
import Link from "next/link";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  isMessageConfigured,
  listOutbox,
  logMessageFailure,
  MessageServiceError,
} from "@/lib/message-client";
import {
  MESSAGE_PAGE_LIMIT,
  nextHrefFor,
  outboxHref,
  parseCursorStack,
  previousHrefFor,
  startOverHrefFor,
  topCursor,
} from "../pagination";
import { toOutboxListRowView } from "../format";
import { MessageNav } from "../message-nav";
import { INVALID_PAGE_LINK_MESSAGE } from "../error-message";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

interface OutboxPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function OutboxPage({ searchParams }: OutboxPageProps) {
  const params = await searchParams;
  const parsed = parseCursorStack(params.cursor);

  const user = await getCurrentUser();
  if (!user) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Outbox</h1>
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
          <h1>Outbox</h1>
          <MessageNav active="outbox" />
          <p>Messages are not configured for this deployment.</p>
        </div>
      </main>
    );
  }

  if (!parsed.valid) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Outbox</h1>
          <MessageNav active="outbox" />
          <p>{INVALID_PAGE_LINK_MESSAGE}</p>
          <Link href={startOverHrefFor("/messages/outbox", "active")}>Start over</Link>
        </div>
      </main>
    );
  }

  const token = await getSessionToken();
  if (!token) {
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Outbox</h1>
          <p>Sign in to view your messages.</p>
          <Link href="/login" className="btn btn-primary">
            Sign in
          </Link>
        </div>
      </main>
    );
  }

  const cursor = topCursor(parsed.stack);
  let data;
  try {
    data = await listOutbox(token, {
      limit: MESSAGE_PAGE_LIMIT,
      ...(cursor === undefined ? {} : { cursor }),
    });
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "invalid_cursor") {
      return (
        <main className="page">
          <div className="container message-container">
            <h1>Outbox</h1>
            <MessageNav active="outbox" />
            <p>{INVALID_PAGE_LINK_MESSAGE}</p>
            <Link href={startOverHrefFor("/messages/outbox", "active")}>Start over</Link>
          </div>
        </main>
      );
    }
    logMessageFailure("outbox list", error);
    return (
      <main className="page">
        <div className="container message-container">
          <h1>Outbox</h1>
          <MessageNav active="outbox" />
          <p>Messages are unavailable right now.</p>
          <Link href={outboxHref(parsed.stack)}>Reload</Link>
        </div>
      </main>
    );
  }

  const rows = data.items.map((item) => toOutboxListRowView(item));
  const nextHref = nextHrefFor("/messages/outbox", "active", parsed.stack, data.nextCursor);
  const previousHref = previousHrefFor("/messages/outbox", "active", parsed.stack);
  const startOverHref = startOverHrefFor("/messages/outbox", "active");

  return (
    <main className="page">
      <div className="container message-container">
        <h1>Outbox</h1>
        <MessageNav active="outbox" />
        <section aria-labelledby="outbox-heading" className="message-section">
          <h2 id="outbox-heading">Sent messages</h2>
          {rows.length === 0 ? (
            <p className="message-empty">No sent messages.</p>
          ) : (
            <ul className="message-list">
              {rows.map((row) => (
                <li key={row.id} className="message-card">
                  <Link href={`/messages/outbox/${row.id}`} className="message-card-link">
                    <span className="message-subject">{row.subject}</span>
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
      </div>
    </main>
  );
}
