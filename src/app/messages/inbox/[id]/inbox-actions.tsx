"use client";

import { useActionState, useState } from "react";
import type { DeliveryState } from "@/lib/message-client";
import { deleteInboxAction, setInboxStateAction, type InboxActionState } from "./actions";

interface Transition {
  label: string;
  pendingLabel: string;
  state: DeliveryState;
}

function transitionsFor(state: DeliveryState): Transition[] {
  switch (state) {
    case "unread":
      return [
        { label: "Mark read", pendingLabel: "Marking read...", state: "read" },
        { label: "Archive", pendingLabel: "Archiving...", state: "archived" },
      ];
    case "read":
      return [
        { label: "Mark unread", pendingLabel: "Marking unread...", state: "unread" },
        { label: "Archive", pendingLabel: "Archiving...", state: "archived" },
      ];
    case "archived":
      return [
        { label: "Mark read", pendingLabel: "Marking read...", state: "read" },
        { label: "Mark unread", pendingLabel: "Marking unread...", state: "unread" },
      ];
  }
}

interface InboxActionsProps {
  id: string;
  state: DeliveryState;
}

export function InboxActions({ id, state }: InboxActionsProps) {
  const [stateResult, stateAction, statePending] = useActionState<
    InboxActionState | null,
    FormData
  >(setInboxStateAction, null);
  const [deleteResult, deleteAction, deletePending] = useActionState<
    InboxActionState | null,
    FormData
  >(deleteInboxAction, null);
  const [lastAction, setLastAction] = useState<"transition" | "delete" | null>(null);
  const transitions = transitionsFor(state);
  const latestResult =
    lastAction === "transition"
      ? stateResult
      : lastAction === "delete"
        ? deleteResult
        : null;
  const statusText = statePending
    ? "Updating message..."
    : deletePending
      ? "Deleting message..."
      : (latestResult?.error ?? "");

  return (
    <div className="message-actions">
      <div className="message-action-buttons">
        {transitions.map((transition) => (
          <form
            key={transition.state}
            action={stateAction}
            onSubmit={() => setLastAction("transition")}
          >
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="state" value={transition.state} />
            <button
              type="submit"
              className="btn btn-outline"
              disabled={statePending || deletePending}
            >
              {statePending ? transition.pendingLabel : transition.label}
            </button>
          </form>
        ))}
        <form
          action={deleteAction}
          onSubmit={(event) => {
            if (!window.confirm("Delete this message?")) {
              event.preventDefault();
              return;
            }
            setLastAction("delete");
          }}
        >
          <input type="hidden" name="id" value={id} />
          <button
            type="submit"
            className="btn btn-outline"
            disabled={statePending || deletePending}
          >
            {deletePending ? "Deleting..." : "Delete"}
          </button>
        </form>
      </div>
      <p className="message-status" aria-live="polite">
        {statusText}
      </p>
    </div>
  );
}
