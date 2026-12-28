import { cookies } from "next/headers";
import { Header } from "@/components/header";
import { PaginationNav } from "@/components/pagination-nav";
import { SESSION_COOKIE } from "@/lib/auth";
import { listSessions, type SessionSummary } from "@/lib/auth-client";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import { RevokeOtherSessionsForm, RevokeSessionForm, SessionControls } from "./session-controls";

const SESSIONS_PAGE_SIZE = 20;

function formatInstant(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

interface AdminSessionsPageProps {
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}

export default async function AdminSessionsPage({
  searchParams,
}: AdminSessionsPageProps) {
  const requestedPage = parsePageParam((await searchParams).page);
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  let sessions: SessionSummary[] | null = null;
  let total = 0;
  let page = requestedPage;
  if (token) {
    try {
      const first = await listSessions(
        token,
        SESSIONS_PAGE_SIZE,
        offsetForPage(requestedPage, SESSIONS_PAGE_SIZE),
      );
      total = first.total;
      page = clampPage(requestedPage, total, SESSIONS_PAGE_SIZE);
      sessions = page === requestedPage
        ? first.items
        : (await listSessions(token, SESSIONS_PAGE_SIZE, offsetForPage(page, SESSIONS_PAGE_SIZE))).items;
    } catch {
      sessions = null;
    }
  }

  return (
    <>
      <Header
        title="Sessions"
        description="Active sign-ins for your account. Tokens stay server-side."
      />
      <p style={{ fontSize: "0.85rem", color: "var(--color-muted)", marginBottom: "1rem" }}>
        Revoking a session signs that device out. Revoking your current session will return you to the
        login page on the next request.
      </p>
      <SessionControls />
      <RevokeOtherSessionsForm />
      {sessions === null ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          Auth service unavailable, or this session could not be listed.
        </p>
      ) : sessions.length === 0 ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>No active sessions.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Session</th>
                <th>Client</th>
                <th>Created</th>
                <th>Last seen</th>
                <th>Expires</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td data-label="Session">
                    <code title={session.id}>{session.id.slice(0, 12)}…</code>
                    {session.current && <span className="badge" style={{ marginLeft: "0.4rem" }}>current</span>}
                  </td>
                  <td data-label="Client">{session.clientId}</td>
                  <td data-label="Created">{new Date(session.createdAt).toLocaleString()}</td>
                  <td data-label="Last seen">{new Date(session.lastSeenAt).toLocaleString()}</td>
                  <td data-label="Expires">
                    <div>idle {formatInstant(session.idleExpiresAt)}</div>
                    <div>absolute {formatInstant(session.absoluteExpiresAt)}</div>
                  </td>
                  <td data-label="Action">
                    <RevokeSessionForm sessionId={session.id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sessions !== null && sessions.length > 0 && (
        <PaginationNav
          page={page}
          totalPages={pageCount(total, SESSIONS_PAGE_SIZE)}
          from={offsetForPage(page, SESSIONS_PAGE_SIZE) + 1}
          to={offsetForPage(page, SESSIONS_PAGE_SIZE) + sessions.length}
          total={total}
          basePath="/admin/sessions"
          itemLabel="sessions"
        />
      )}
    </>
  );
}
