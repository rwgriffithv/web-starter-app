"use client";

import { useActionState } from "react";
import { retryFanoutAction, type FanoutRetryState } from "./actions";

interface FanoutRetryButtonProps {
  messageId: string;
  label?: string;
}

export function FanoutRetryButton({
  messageId,
  label = "Retry fan-out",
}: FanoutRetryButtonProps) {
  const [state, action, pending] = useActionState<FanoutRetryState | null, FormData>(
    retryFanoutAction,
    null,
  );
  return (
    <form action={action} className="message-inline-form">
      <input type="hidden" name="messageId" value={messageId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Retrying..." : label}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Queueing retry..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
