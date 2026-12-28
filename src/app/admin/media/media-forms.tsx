"use client";

import { useActionState } from "react";
import { ActionMessage, inputStyle, type ActionState } from "@/components/admin/form";
import type { MediaSettings } from "@/lib/media-client";
import { clearBackground, saveMediaSettings } from "./actions";

const initialState: ActionState | null = null;

interface ClearBackgroundFormProps {
  target: "home" | "admin";
  label: string;
}

export function ClearBackgroundForm({ target, label }: ClearBackgroundFormProps) {
  const [state, action, pending] = useActionState(clearBackground, initialState);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm("Remove this background? The media reference is deleted immediately.")) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="target" value={target} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {label}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}

interface MediaSettingsFormProps {
  mediaSettings: MediaSettings;
}

export function MediaSettingsForm({ mediaSettings }: MediaSettingsFormProps) {
  const [state, action, pending] = useActionState(saveMediaSettings, initialState);
  return (
    <form action={action}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 16rem), 1fr))",
          gap: "0.75rem",
        }}
      >
        {mediaSettings.definitions.map((def) => (
          <div key={def.key} style={{ minWidth: 0 }}>
            <label
              htmlFor={`setting_${def.key}`}
              style={{ display: "block", fontSize: "0.8rem", marginBottom: "0.25rem" }}
            >
              {def.label}
              {def.unit ? ` (${def.unit})` : ""}
            </label>
            <input
              id={`setting_${def.key}`}
              name={`setting_${def.key}`}
              type="number"
              min={def.min}
              max={def.max}
              defaultValue={mediaSettings.settings[def.key] ?? def.default}
              style={inputStyle}
            />
          </div>
        ))}
      </div>
      <button type="submit" className="btn btn-primary" style={{ marginTop: "0.75rem" }} disabled={pending}>
        Save
      </button>
      <ActionMessage state={state} />
    </form>
  );
}
