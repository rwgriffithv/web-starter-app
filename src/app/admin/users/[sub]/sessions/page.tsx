import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/header";
import { PaginationNav } from "@/components/pagination-nav";
import {
  AuthServiceError,
  getUser,
  listUserSessions,
  type SessionSummary,
} from "@/lib/auth-client";
import { logServerFailure } from "@/lib/observability";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import { RevokeAllUserSessionsForm, RevokeUserSessionForm } from "./session-controls";

const SESSIONS_PAGE_SIZE = 20;

function formatInstant(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

interface AdminUserSessionsPageProps {
  params: Promise<{ sub: string }>;
  searchParams: Promise<{ page?: string | string[] | undefined }>;
}

export default async function AdminUserSessionsPage({
  params,
  searchParams,
}: AdminUserSessionsPageProps) {
  const { sub } = await params;
  const requestedPage = parsePageParam((await searchParams).page);

  let username = sub;
  try {
    const user = await getUser(sub);
    username = user.username;
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) notFound();
    logServerFailure("admin user read", error);
    return (
      <>
        <Header title="User Sessions" description="Sessions for this account." />
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          The auth service is unavailable. Try again shortly.
        </p>
      </>
    );
  }

  let sessions: SessionSummary[] | null = null;
  let total = 0;
  let page = requestedPage;
  try {
    const first = await listUserSessions(
      sub,
      SESSIONS_PAGE_SIZE,
      offsetForPage(requestedPage, SESSIONS_PAGE_SIZE),
    );
    total = first.total;
    page = clampPage(requestedPage, total, SESSIONS_PAGE_SIZE);
    sessions = page === requestedPage
      ? first.items
      : (await listUserSessions(sub, SESSIONS_PAGE_SIZE, offsetForPage(page, SESSIONS_PAGE_SIZE))).items;
  } catch (error) {
    logServerFailure("admin user sessions read", error);
  }

  return (
    <>
      <Header
        title={`Sessions: ${username}`}
        description="Active sign-ins for this account. Revoking a session signs that device out."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/users">← Back to users</Link>
      </p>
      <RevokeAllUserSessionsForm sub={sub} username={username} />
      {sessions === null ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          Sessions could not be listed right now.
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
                <th>IP / agent</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td data-label="Session">
                    <code title={session.id}>{session.id.slice(0, 12)}…</code>
                  </td>
                  <td data-label="Client">{session.clientId}</td>
                  <td data-label="Created">{new Date(session.createdAt).toLocaleString()}</td>
                  <td data-label="Last seen">{new Date(session.lastSeenAt).toLocaleString()}</td>
                  <td data-label="Expires">
                    <div>idle {formatInstant(session.idleExpiresAt)}</div>
                    <div>absolute {formatInstant(session.absoluteExpiresAt)}</div>
                  </td>
                  <td data-label="IP / agent">
                    <div>{session.clientIp ?? "—"}</div>
                    <div style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
                      {session.userAgent ?? ""}
                    </div>
                  </td>
                  <td data-label="Action">
                    <RevokeUserSessionForm sub={sub} sessionId={session.id} />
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
          basePath={`/admin/users/${encodeURIComponent(sub)}/sessions`}
          itemLabel="sessions"
        />
      )}
    </>
  );
}
