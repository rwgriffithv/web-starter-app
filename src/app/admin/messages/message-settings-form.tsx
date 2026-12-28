"use client";

import { useActionState } from "react";
import { inputStyle } from "@/components/admin/form";
import type { MessageSettings } from "@/lib/message-client";
import { saveMessageSettingsAction, type MessageSettingsActionState } from "./actions";

interface MessageSettingsFormProps {
  settings: MessageSettings;
}

export function MessageSettingsForm({ settings }: MessageSettingsFormProps) {
  const [state, action, pending] = useActionState<
    MessageSettingsActionState | null,
    FormData
  >(saveMessageSettingsAction, null);

  return (
    <form key={JSON.stringify(settings.settings)} action={action} noValidate>
      <div className="message-settings-grid">
        {settings.definitions.map((definition) => {
          const effective = settings.settings[definition.key] ?? definition.default;
          const inputId = `setting_${definition.key}`;
          return (
            <div key={definition.key} className="message-setting-field">
              <label htmlFor={inputId}>
                {definition.label}
                {definition.unit ? ` (${definition.unit})` : ""}
              </label>
              <input
                id={inputId}
                name={`setting_${definition.key}`}
                type="number"
                min={definition.min}
                max={definition.max}
                step={1}
                defaultValue={effective}
                style={inputStyle}
              />
              <p className="message-help">
                <code>{definition.key}</code> · {definition.min}–{definition.max} · default{" "}
                {definition.default}
              </p>
            </div>
          );
        })}
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save settings"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending
          ? "Saving message settings..."
          : (state?.error ?? (state?.success ? "Message settings saved." : ""))}
      </p>
    </form>
  );
}
