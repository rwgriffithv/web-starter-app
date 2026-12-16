"use client";

import { useActionState } from "react";
import { ActionMessage, inputStyle, type ActionState } from "@/components/admin/form";
import type { ActiveInterruptProfile } from "@/lib/speech-active-profile";
import type { SpeechPhraseProfile } from "@/lib/speech-contract";
import { setActiveSpeechProfile } from "./actions";

const initialState: ActionState | null = null;

interface ActiveProfileFormProps {
  active: ActiveInterruptProfile;
  profiles: SpeechPhraseProfile[];
}

export function ActiveProfileForm({ active, profiles }: ActiveProfileFormProps) {
  const [state, action, pending] = useActionState(setActiveSpeechProfile, initialState);
  const currentIsKnown = active.id !== null && profiles.some((profile) => profile.id === active.id);
  const defaultValue = active.id ?? "";

  return (
    <form
      key={`${active.raw ?? "none"}:${profiles
        .map((profile) => `${profile.id}:${profile.enabled}:${profile.label}`)
        .join("|")}`}
      action={action}
    >
      <div style={{ display: "flex", gap: "0.5rem", alignItems: "end", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 18rem", minWidth: 0 }}>
          <label
            htmlFor="active-profile"
            style={{ display: "block", fontSize: "0.8rem", marginBottom: "0.2rem" }}
          >
            Active interrupt profile
          </label>
          <select
            id="active-profile"
            name="profile_id"
            defaultValue={defaultValue}
            style={inputStyle}
          >
            <option value="">None (disable interrupt)</option>
            {active.id !== null && !currentIsKnown ? (
              <option value={active.id}>Current: {active.id} (missing)</option>
            ) : null}
            {profiles.map((profile) => (
              <option key={profile.id} value={profile.id}>
                {profile.label} ({profile.id}){profile.enabled ? "" : " — disabled"}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Saving..." : "Save active profile"}
        </button>
      </div>
      <p style={{ color: "var(--color-muted)", fontSize: "0.75rem", margin: "0.35rem 0 0" }}>
        New sessions use this profile for interrupt only. Phrase-detection profiles are requested
        per feature/page through the capability endpoint and are not globally selected. Existing
        sessions keep the profile they started with. Selecting None disables interrupt for new
        sessions and prevents a future seed from re-enabling it.
      </p>
      <ActionMessage
        state={state}
        successText="Active interrupt profile saved. New sessions use it for interrupt."
      />
    </form>
  );
}
