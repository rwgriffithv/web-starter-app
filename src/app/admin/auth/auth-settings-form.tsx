"use client";

import { useActionState } from "react";
import { ActionMessage, inputStyle, type ActionState } from "@/components/admin/form";
import type { AuthSettings, SettingDefinition } from "@/lib/auth-client";
import { saveAuthSettings } from "./actions";

const initialState: ActionState | null = null;

interface SettingGroup {
  title: string;
  description: string;
  defs: SettingDefinition[];
}

const GROUP_MATCHERS: { title: string; description: string; match: (key: string) => boolean }[] = [
  {
    title: "Token lifetimes",
    description: "Applies to newly issued tokens; existing tokens keep their lifetime.",
    match: (key) => key.endsWith("_ttl_seconds"),
  },
  {
    title: "Password work capacity",
    description:
      "Bounds concurrent password hashing and verification plus the waiting-request queue; full capacity returns password_busy.",
    match: (key) => key === "password_concurrency" || key === "password_queue",
  },
  {
    title: "Password policy",
    description: "Enforced on creation and password changes.",
    match: (key) => key === "password_min_length",
  },
  {
    title: "Rate limits",
    description: "Per client IP and per username, counted per window.",
    match: (key) => key.includes("rate_limit"),
  },
  {
    title: "Audit",
    description: "How long account audit events are retained.",
    match: (key) => key.startsWith("audit_"),
  },
];

/** Group service-defined settings so the page reads as sections, not a wall. */
function groupDefinitions(definitions: SettingDefinition[]): SettingGroup[] {
  const groups: SettingGroup[] = GROUP_MATCHERS.map((matcher) => ({
    title: matcher.title,
    description: matcher.description,
    defs: [],
  }));
  const other: SettingDefinition[] = [];
  for (const def of definitions) {
    const index = GROUP_MATCHERS.findIndex((matcher) => matcher.match(def.key));
    if (index === -1) {
      other.push(def);
    } else {
      groups[index]?.defs.push(def);
    }
  }
  if (other.length > 0) {
    groups.push({ title: "Other", description: "Settings not yet grouped.", defs: other });
  }
  return groups.filter((group) => group.defs.length > 0);
}

interface AuthSettingsFormProps {
  authSettings: AuthSettings;
}

export function AuthSettingsForm({ authSettings }: AuthSettingsFormProps) {
  const [state, action, pending] = useActionState(saveAuthSettings, initialState);
  const groups = groupDefinitions(authSettings.definitions);

  return (
    <form action={action} style={{ maxWidth: "56rem" }}>
      {groups.map((group) => (
        <fieldset
          key={group.title}
          style={{
            border: "1px solid var(--color-border)",
            borderRadius: "var(--radius)",
            padding: "1rem",
            marginBottom: "1rem",
          }}
        >
          <legend style={{ padding: "0 0.4rem", fontSize: "0.9rem", fontWeight: 600 }}>
            {group.title}
          </legend>
          <p style={{ fontSize: "0.75rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            {group.description}
          </p>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 16rem), 1fr))",
              gap: "0.9rem",
            }}
          >
            {group.defs.map((def) => (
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
                  defaultValue={authSettings.settings[def.key] ?? def.default}
                  style={inputStyle}
                />
                <p style={{ fontSize: "0.7rem", color: "var(--color-muted)", marginTop: "0.15rem" }}>
                  {def.key} · {def.min}–{def.max}
                </p>
              </div>
            ))}
          </div>
        </fieldset>
      ))}

      <button type="submit" className="btn btn-primary" disabled={pending}>
        Save
      </button>
      <ActionMessage state={state} />
      {state?.success && (
        <p style={{ fontSize: "0.8rem", color: "#1d7a3a", marginTop: "0.5rem" }}>Saved.</p>
      )}
    </form>
  );
}
