"use client";

import { useActionState, useState } from "react";
import { saveDisplayNameAction, type DisplayNameActionState } from "./actions";

export function DisplayNameForm({ currentName }: { currentName: string }) {
  const [name, setName] = useState(currentName);
  const [state, formAction, pending] = useActionState<DisplayNameActionState | null, FormData>(
    async (previousState, formData) => {
      const result = await saveDisplayNameAction(previousState, formData);
      if (result.success && result.data?.name !== undefined) {
        setName(result.data.name);
      }
      return result;
    },
    null,
  );

  return (
    <form action={formAction} className="message-form">
      <div className="form-group">
        <label htmlFor="display-name">Display name</label>
        <input
          id="display-name"
          name="name"
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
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
