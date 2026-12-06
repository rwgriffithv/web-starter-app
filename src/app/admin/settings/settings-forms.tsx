"use client";

import { useActionState } from "react";
import type { MediaSettings } from "@/lib/media-client";
import {
  clearBackground,
  saveMediaSettings,
  updateSiteName,
  type ActionState,
} from "./actions";

const initialState: ActionState | null = null;

function ActionMessage({ state }: { state: ActionState | null }) {
  if (!state || state.success) return null;
  return (
    <p style={{ fontSize: "0.8rem", color: "#c0392b", marginTop: "0.5rem" }}>{state.error}</p>
  );
}

export function SiteNameForm({ siteName }: { siteName: string }) {
  const [state, action, pending] = useActionState(updateSiteName, initialState);
  return (
    <form action={action}>
      <div style={{ marginBottom: "1.5rem" }}>
        <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>
          Application Name
        </h3>
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.5rem" }}>
          {siteName}
        </p>
        <input
          type="text"
          name="siteName"
          defaultValue={siteName}
          style={{ width: "100%", padding: "0.5rem 0.75rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius)", fontSize: "0.875rem" }}
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        Save
      </button>
      <ActionMessage state={state} />
    </form>
  );
}

export function ClearBackgroundForm({ target, label }: { target: "home" | "admin"; label: string }) {
  const [state, action, pending] = useActionState(clearBackground, initialState);
  return (
    <form action={action}>
      <input type="hidden" name="target" value={target} />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {label}
      </button>
      <ActionMessage state={state} />
    </form>
  );
}

export function MediaSettingsForm({ mediaSettings }: { mediaSettings: MediaSettings }) {
  const [state, action, pending] = useActionState(saveMediaSettings, initialState);
  return (
    <form action={action}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: "0.75rem" }}>
        {mediaSettings.definitions.map((def) => (
          <div key={def.key}>
            <label htmlFor={`setting_${def.key}`} style={{ display: "block", fontSize: "0.8rem", marginBottom: "0.25rem" }}>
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
              style={{ width: "100%", padding: "0.4rem 0.6rem", border: "1px solid var(--color-border)", borderRadius: "var(--radius)", fontSize: "0.85rem" }}
            />
          </div>
        ))}
      </div>
      <button type="submit" className="btn btn-primary" style={{ marginTop: "0.75rem" }} disabled={pending}>
        Save limits
      </button>
      <ActionMessage state={state} />
    </form>
  );
}
