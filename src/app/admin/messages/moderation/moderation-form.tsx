"use client";

import { useActionState } from "react";
import { ActionMessage } from "@/components/admin/form";
import {
  revokeModerationWarningAction,
  saveModerationBlockWordsAction,
  type ModerationBlockWordsActionState,
  type ModerationRevokeActionState,
} from "./actions";

interface ModerationBlockWordsFormProps {
  revision: number;
  terms: string;
}

export function ModerationBlockWordsForm({
  revision,
  terms,
}: ModerationBlockWordsFormProps) {
  const [state, action, pending] = useActionState<
    ModerationBlockWordsActionState | null,
    FormData
  >(saveModerationBlockWordsAction, null);

  return (
    <form className="message-form" action={action} noValidate>
      <input type="hidden" name="expectedRevision" value={String(revision)} />
      <div className="form-group">
        <label htmlFor="moderation-block-words">Blocked words</label>
        <textarea
          id="moderation-block-words"
          name="terms"
          rows={16}
          defaultValue={terms}
          spellCheck={false}
        />
        <p className="message-help">
          Enter one word or phrase per line. Blank lines are ignored; up to 5,000
          terms. The message service owns term normalization and literal matching;
          saving replaces the whole block list and fails if another admin saved a
          newer revision first.
        </p>
        <p className="message-help">
          App-readable (plaintext and managed) messages and display names that
          match a blocked word are rejected without creating a warning or ban;
          end-to-end encrypted messages are not scanned.
        </p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save blocked words"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Saving blocked words..."
          : (state?.error ?? (state?.success ? "Blocked words saved." : ""))}
      </p>
    </form>
  );
}

interface RevokeModerationWarningFormProps {
  sub: string;
  warningId: string;
}

export function RevokeModerationWarningForm({
  sub,
  warningId,
}: RevokeModerationWarningFormProps) {
  const [state, action, pending] = useActionState<
    ModerationRevokeActionState | null,
    FormData
  >(revokeModerationWarningAction, null);

  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (
          !window.confirm(
            "Revoke this moderation warning? It will no longer be shown as an active warning.",
          )
        ) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="sub" value={sub} />
      <input type="hidden" name="warningId" value={warningId} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Revoking..." : "Revoke warning"}
      </button>
      <ActionMessage state={state} successText="Warning revoked." />
    </form>
  );
}
