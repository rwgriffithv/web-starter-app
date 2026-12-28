"use client";

import { useActionState, useState } from "react";
import { saveDisplayNameAction, type DisplayNameActionState } from "./actions";

interface DisplayNameDraft {
  value: string;
  actionState: DisplayNameActionState | null;
}

interface DisplayNameFormProps {
  currentName: string;
}

export function DisplayNameForm({ currentName }: DisplayNameFormProps) {
  const [state, formAction, pending] = useActionState<DisplayNameActionState | null, FormData>(
    saveDisplayNameAction,
    null,
  );
  const [draft, setDraft] = useState<DisplayNameDraft>({ value: currentName, actionState: state });
  const savedName =
    state?.success && state.data?.name !== undefined ? state.data.name : undefined;
  // Keep the draft visible while its action state is current; a newer successful
  // result replaces it with the server-normalized name in the same commit.
  const name = draft.actionState === state || savedName === undefined ? draft.value : savedName;

  return (
    <form action={formAction} className="message-form">
      <div className="form-group">
        <label htmlFor="display-name">Display name</label>
        <input
          id="display-name"
          name="name"
          type="text"
          value={name}
          onChange={(event) => setDraft({ value: event.target.value, actionState: state })}
          aria-describedby="display-name-help"
        />
        <p id="display-name-help" className="message-help">
          1–128 bytes (UTF-8); non-Latin text uses more bytes.
        </p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save display name"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Saving display name..." : (state?.error ?? (state?.success ? "Display name saved." : ""))}
      </p>
    </form>
  );
}
