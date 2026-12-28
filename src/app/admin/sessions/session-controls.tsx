"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionMessage, type ActionState } from "@/components/admin/form";
import { isBoolean, isRecord, isString } from "@/lib/guards";
import { revokeOtherSessionsAction, revokeSessionAction } from "./actions";

const initialState: ActionState | null = null;

function parseProbe(value: unknown): { authenticated: boolean; username: string | null; isAdmin: boolean } | null {
  if (!isRecord(value) || !isBoolean(value.authenticated)) return null;
  const username = isString(value.username) ? value.username : null;
  const isAdmin = isBoolean(value.isAdmin) ? value.isAdmin : false;
  return { authenticated: value.authenticated, username, isAdmin };
}

/** Exercises the client-facing session probe. Tokens never reach the browser. */
export function SessionControls() {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function probe(): Promise<void> {
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/auth/session", { cache: "no-store" });
      const body = parseProbe(await response.json());
      if (!body) {
        setMessage("Unexpected response from the session probe.");
      } else if (!body.authenticated) {
        setMessage("Not authenticated.");
      } else {
        setMessage(`Authenticated as ${body.username ?? "unknown"}${body.isAdmin ? " (admin)" : ""}.`);
      }
      router.refresh();
    } catch {
      setMessage("Session probe failed.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div style={{ marginBottom: "1.5rem" }}>
      <button type="button" className="btn btn-outline" onClick={probe} disabled={pending}>
        {pending ? "Checking…" : "Check session"}
      </button>
      {message && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.5rem" }}>{message}</p>
      )}
    </div>
  );
}

interface RevokeSessionFormProps {
  sessionId: string;
}

export function RevokeSessionForm({ sessionId }: RevokeSessionFormProps) {
  const [state, action, pending] = useActionState(revokeSessionAction, initialState);
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="sessionId" value={sessionId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking…" : "Revoke"}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}

export function RevokeOtherSessionsForm() {
  const [state, action, pending] = useActionState(revokeOtherSessionsAction, initialState);
  return (
    <form action={action} style={{ marginBottom: "1rem" }}>
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking…" : "Sign out other sessions"}
      </button>
      <ActionMessage state={state} successText="Other sessions revoked." />
    </form>
  );
}
