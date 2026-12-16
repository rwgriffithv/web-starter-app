"use client";

import { useActionState } from "react";
import { ActionMessage, inputStyle, type ActionState } from "@/components/admin/form";
import type { SpeechSettings } from "@/lib/speech-contract";
import { saveSpeechSettings } from "./actions";
import { groupSpeechSettings, settingStep } from "./settings-groups";

const initialState: ActionState | null = null;

interface SpeechSettingsFormProps {
  settings: SpeechSettings;
}

export function SpeechSettingsForm({ settings }: SpeechSettingsFormProps) {
  const [state, action, pending] = useActionState(saveSpeechSettings, initialState);
  const groups = groupSpeechSettings(settings.definitions);

  return (
    <form key={JSON.stringify(settings.settings)} action={action}>
      <p style={{ color: "var(--color-muted)", fontSize: "0.8rem", marginBottom: "0.75rem" }}>
        Changes apply to new sessions; existing sessions keep their current profile and behavior.
      </p>
      {groups.map((group) => (
        <fieldset
          key={group.title}
          style={{
            border: "1px solid var(--color-border)",
            borderRadius: "var(--radius)",
            padding: "0.75rem",
            marginBottom: "0.75rem",
          }}
        >
          <legend style={{ fontSize: "0.85rem", fontWeight: 600, padding: "0 0.25rem" }}>
            {group.title}
          </legend>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 16rem), 1fr))",
              gap: "0.75rem",
            }}
          >
            {group.definitions.map((definition) => {
              const effective = settings.settings[definition.key] ?? definition.default;
              const inputId = `setting_${definition.key}`;
              return (
                <div key={definition.key} style={{ minWidth: 0 }}>
                  <label htmlFor={inputId} style={{ display: "block", fontSize: "0.8rem" }}>
                    {definition.label}
                    {definition.unit ? ` (${definition.unit})` : ""}
                  </label>
                  <input
                    id={inputId}
                    name={`setting_${definition.key}`}
                    type="number"
                    min={definition.min}
                    max={definition.max}
                    step={settingStep(definition)}
                    defaultValue={effective}
                    style={inputStyle}
                  />
                  <p style={{ color: "var(--color-muted)", fontSize: "0.7rem", margin: "0.2rem 0 0" }}>
                    <code>{definition.key}</code> · {definition.min}–{definition.max} · default{" "}
                    {definition.default}
                  </p>
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Saving..." : "Save settings"}
      </button>
      <ActionMessage state={state} successText="Saved. New sessions use these values." />
    </form>
  );
}
