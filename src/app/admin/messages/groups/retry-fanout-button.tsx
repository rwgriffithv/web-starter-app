"use client";

import { useActionState } from "react";
import {
  retryFailedFanoutAction,
  type FailedFanoutRetryState,
} from "./actions";

export function FailedFanoutRetryButton({ messageId }: { messageId: string }) {
  const [state, action, pending] = useActionState<FailedFanoutRetryState | null, FormData>(
    retryFailedFanoutAction,
    null,
  );
  return (
    <form action={action} className="message-inline-form">
      <input type="hidden" name="messageId" value={messageId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Retrying..." : "Retry fan-out"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Queueing retry..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
