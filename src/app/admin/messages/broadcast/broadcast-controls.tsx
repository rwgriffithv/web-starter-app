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
        {pending
          ? "Starting a new broadcast and staging its explicit audience..."
          : (state?.error ?? state?.message ?? "")}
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
          ? "Scanning bounded auth window and staging the explicit audience..."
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
            "Abandon this broadcast? It will not send or resume and cleanup will retry before the next broadcast.",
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
