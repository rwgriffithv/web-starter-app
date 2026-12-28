"use client";

import { useActionState } from "react";
import { ActionMessage, type ActionState } from "@/components/admin/form";
import { revokeAllUserSessionsAction, revokeUserSessionAction } from "./actions";

const initialState: ActionState | null = null;

interface RevokeUserSessionFormProps {
  sub: string;
  sessionId: string;
}

export function RevokeUserSessionForm({ sub, sessionId }: RevokeUserSessionFormProps) {
  const [state, action, pending] = useActionState(revokeUserSessionAction, initialState);
  return (
    <form action={action} style={{ display: "inline" }}>
      <input type="hidden" name="sub" value={sub} />
      <input type="hidden" name="sessionId" value={sessionId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking…" : "Revoke"}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}

interface RevokeAllUserSessionsFormProps {
  sub: string;
  username: string;
}

export function RevokeAllUserSessionsForm({ sub, username }: RevokeAllUserSessionsFormProps) {
  const [state, action, pending] = useActionState(revokeAllUserSessionsAction, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(`Sign "${username}" out of every session?`)) {
          event.preventDefault();
        }
      }}
      style={{ marginBottom: "1rem" }}
    >
      <input type="hidden" name="sub" value={sub} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking…" : "Sign out everywhere"}
      </button>
      <ActionMessage state={state} successText="All sessions revoked." />
    </form>
  );
}
