"use client";

import { useActionState } from "react";
import { ActionMessage } from "@/components/admin/form";
import {
  revokeModerationWarningAction,
  saveModerationLexiconAction,
  type ModerationLexiconActionState,
  type ModerationRevokeActionState,
} from "./actions";

export function ModerationLexiconForm({
  revision,
  termsJson,
}: {
  revision: number;
  termsJson: string;
}) {
  const [state, action, pending] = useActionState<
    ModerationLexiconActionState | null,
    FormData
  >(saveModerationLexiconAction, null);

  return (
    <form className="message-form" action={action} noValidate>
      <input type="hidden" name="expectedRevision" value={String(revision)} />
      <div className="form-group">
        <label htmlFor="moderation-lexicon-terms">Moderation lexicon JSON</label>
        <textarea
          id="moderation-lexicon-terms"
          name="terms"
          rows={16}
          defaultValue={termsJson}
          spellCheck={false}
        />
        <p className="message-help">
          JSON array of {"{term, action}"} objects; action is &quot;warn&quot; or
          &quot;block&quot;. Up to 5,000 terms. The message service owns term
          normalization and literal matching; saving replaces the whole lexicon
          and fails if another admin saved a newer revision first.
        </p>
        <p className="message-help">
          Plaintext and managed messages are scanned using the text supplied by
          the parent BFF; end-to-end encrypted messages are not scanned.
        </p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save lexicon"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Saving moderation lexicon..."
          : (state?.error ?? (state?.success ? "Moderation lexicon saved." : ""))}
      </p>
    </form>
  );
}

export function RevokeModerationWarningForm({
  sub,
  warningId,
}: {
  sub: string;
  warningId: string;
}) {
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
