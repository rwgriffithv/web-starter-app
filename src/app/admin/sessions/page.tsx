import { cookies } from "next/headers";
import { Header } from "@/components/header";
import { ACCESS_COOKIE } from "@/lib/auth";
import { listSessions, type SessionSummary } from "@/lib/auth-client";
import { RevokeSessionForm, SessionControls } from "./session-controls";

export default async function AdminSessionsPage() {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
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
        description="Active sign-ins for your account, plus the client session probe and refresh routes."
      />
      <p style={{ fontSize: "0.85rem", color: "var(--color-muted)", marginBottom: "1rem" }}>
        Revoking a session signs that device out. Revoking your current session will return you to the
        login page on the next request.
      </p>
      <SessionControls />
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
              <th>Created</th>
              <th>Expires</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.familyId}>
                <td>
                  <code title={session.familyId}>{session.familyId.slice(0, 12)}…</code>
                </td>
                <td>{new Date(session.createdAt).toLocaleString()}</td>
                <td>{new Date(session.expiresAt * 1000).toLocaleString()}</td>
                <td>
                  <RevokeSessionForm familyId={session.familyId} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
