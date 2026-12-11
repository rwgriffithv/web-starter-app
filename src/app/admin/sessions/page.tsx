import { cookies } from "next/headers";
import { Header } from "@/components/header";
import { SESSION_COOKIE } from "@/lib/auth";
import { listSessions, type SessionSummary } from "@/lib/auth-client";
import { RevokeOtherSessionsForm, RevokeSessionForm, SessionControls } from "./session-controls";

function formatInstant(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

export default async function AdminSessionsPage() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  let sessions: SessionSummary[] | null = null;
  if (token) {
    try {
      sessions = (await listSessions(token)).items;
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
                <td>
                  <code title={session.id}>{session.id.slice(0, 12)}…</code>
                  {session.current && <span className="badge" style={{ marginLeft: "0.4rem" }}>current</span>}
                </td>
                <td>{session.clientId}</td>
                <td>{new Date(session.createdAt).toLocaleString()}</td>
                <td>{new Date(session.lastSeenAt).toLocaleString()}</td>
                <td>
                  <div>idle {formatInstant(session.idleExpiresAt)}</div>
                  <div>absolute {formatInstant(session.absoluteExpiresAt)}</div>
                </td>
                <td>
                  <RevokeSessionForm sessionId={session.id} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
