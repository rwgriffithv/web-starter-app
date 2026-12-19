"use client";

import { useActionState } from "react";
import {
  abandonBroadcastAction,
  advanceBroadcastAction,
  startBroadcastAction,
  type BroadcastActionState,
} from "./actions";

export function StartBroadcastForm() {
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    startBroadcastAction,
    null,
  );
  return (
    <form action={action} className="message-form">
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Starting..." : "Start new broadcast"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Creating a new broadcast group..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}

export function AdvanceBroadcastForm({ broadcastId }: { broadcastId: string }) {
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    advanceBroadcastAction,
    null,
  );
  return (
    <form action={action} className="message-form">
      <input type="hidden" name="broadcastId" value={broadcastId} />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Scanning..." : "Scan next window"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Scanning bounded auth window and ingesting members..."
          : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}

export function AbandonBroadcastForm({ broadcastId }: { broadcastId: string }) {
  const [state, action, pending] = useActionState<BroadcastActionState | null, FormData>(
    abandonBroadcastAction,
    null,
  );
  return (
    <form
      action={action}
      className="message-form"
      onSubmit={(event) => {
        if (
          !window.confirm(
            "Abandon this broadcast? It will not send or resume; start a new broadcast to send.",
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="broadcastId" value={broadcastId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Abandoning..." : "Abandon broadcast"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Abandoning broadcast..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
