import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/header";
import {
  AuthServiceError,
  getUser,
  listUserSessions,
  type SessionSummary,
} from "@/lib/auth-client";
import { logServerFailure } from "@/lib/observability";
import { RevokeAllUserSessionsForm, RevokeUserSessionForm } from "./session-controls";

function formatInstant(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

export default async function AdminUserSessionsPage({
  params,
}: {
  params: Promise<{ sub: string }>;
}) {
  const { sub } = await params;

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
  try {
    sessions = (await listUserSessions(sub)).items;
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
                <td>
                  <code title={session.id}>{session.id.slice(0, 12)}…</code>
                </td>
                <td>{session.clientId}</td>
                <td>{new Date(session.createdAt).toLocaleString()}</td>
                <td>{new Date(session.lastSeenAt).toLocaleString()}</td>
                <td>
                  <div>idle {formatInstant(session.idleExpiresAt)}</div>
                  <div>absolute {formatInstant(session.absoluteExpiresAt)}</div>
                </td>
                <td>
                  <div>{session.clientIp ?? "—"}</div>
                  <div style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
                    {session.userAgent ?? ""}
                  </div>
                </td>
                <td>
                  <RevokeUserSessionForm sub={sub} sessionId={session.id} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
