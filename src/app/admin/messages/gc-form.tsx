"use client";

import { useActionState } from "react";
import { runMessageGcAction, type MessageGcActionState } from "./actions";

const GC_COUNT_FIELDS = [
  { key: "deliveriesPurged", label: "Deliveries purged" },
  { key: "messagesPurged", label: "Messages purged" },
  { key: "emailJobsPurged", label: "Email jobs purged" },
  { key: "audiencesPurged", label: "Audiences purged" },
  { key: "tombstonesCreated", label: "Tombstones created" },
  { key: "tombstonesPurged", label: "Tombstones purged" },
  { key: "verificationHashesCleared", label: "Verification hashes cleared" },
  { key: "moderationWarningsPurged", label: "Moderation warnings purged" },
  { key: "moderationEventsPurged", label: "Moderation events purged" },
] as const;

export function GcForm() {
  const [state, action, pending] = useActionState<MessageGcActionState | null, FormData>(
    runMessageGcAction,
    null,
  );

  return (
    <div>
      <p>
        Retention cleanup permanently purges soft-deleted or expired deliveries, old
        terminal email jobs, and unreferenced audiences past their retention window.
        Deliveries with pending or sending email jobs are skipped.
      </p>
      <form
        action={action}
        onSubmit={(event) => {
          if (
            !window.confirm(
              "Run message cleanup now? Soft-deleted or expired deliveries and old terminal email jobs will be permanently purged.",
            )
          ) {
            event.preventDefault();
          }
        }}
      >
        <button type="submit" className="btn btn-outline" disabled={pending}>
          {pending ? "Running cleanup..." : "Run cleanup"}
        </button>
      </form>
      <p className="message-status" aria-live="polite">
        {pending ? "Running message cleanup..." : (state?.error ?? "")}
      </p>
      {state?.success && state.result ? (
        <dl className="message-meta-list message-gc-result" aria-label="Cleanup result">
          {GC_COUNT_FIELDS.map((field) => (
            <div key={field.key} className="message-gc-row">
              <dt>{field.label}</dt>
              <dd>{state.result?.[field.key]}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
