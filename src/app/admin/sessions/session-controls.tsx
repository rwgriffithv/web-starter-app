"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionMessage, type ActionState } from "@/components/admin/form";
import { isBoolean, isRecord, isString } from "@/lib/guards";
import { revokeSessionAction } from "./actions";

const initialState: ActionState | null = null;

function parseProbe(value: unknown): { authenticated: boolean; username: string | null; isAdmin: boolean } | null {
  if (!isRecord(value) || !isBoolean(value.authenticated)) return null;
  const username = isString(value.username) ? value.username : null;
  const isAdmin = isBoolean(value.isAdmin) ? value.isAdmin : false;
  return { authenticated: value.authenticated, username, isAdmin };
}

/**
 * Exercises the two client-facing session routes: the introspection probe and
 * the cookie-rotating refresh route. Both stay server-side; the browser never
 * sees a token.
 */
export function SessionControls() {
  const router = useRouter();
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<"probe" | "refresh" | null>(null);

  async function probe(): Promise<void> {
    setPending("probe");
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
    } catch {
      setMessage("Session probe failed.");
    } finally {
      setPending(null);
    }
  }

  async function refresh(): Promise<void> {
    setPending("refresh");
    setMessage(null);
    try {
      const response = await fetch("/api/auth/refresh", { method: "POST" });
      if (!response.ok) {
        setMessage("Refresh failed; sign in again.");
        return;
      }
      setMessage("Session refreshed. Access and refresh cookies were rotated.");
      router.refresh();
    } catch {
      setMessage("Refresh failed; sign in again.");
    } finally {
      setPending(null);
    }
  }

  return (
    <div style={{ marginBottom: "1.5rem" }}>
      <button type="button" className="btn btn-outline" onClick={probe} disabled={pending !== null}>
        {pending === "probe" ? "Checking…" : "Check session"}
      </button>{" "}
      <button type="button" className="btn btn-primary" onClick={refresh} disabled={pending !== null}>
        {pending === "refresh" ? "Refreshing…" : "Refresh session"}
      </button>
      {message && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.5rem" }}>{message}</p>
      )}
    </div>
  );
}

export function RevokeSessionForm({ familyId }: { familyId: string }) {
  const [state, action, pending] = useActionState(revokeSessionAction, initialState);
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="familyId" value={familyId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking…" : "Revoke"}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}
