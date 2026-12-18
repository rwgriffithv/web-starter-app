"use client";

import { useActionState, useState } from "react";
import { ActionMessage, inputStyle, type ActionState } from "@/components/admin/form";
import { truncateCodePoints } from "@/lib/speech-format";
import type { SpeechPhraseProfile } from "@/lib/speech-contract";
import { saveOrDeleteSpeechProfile } from "./actions";

const initialState: ActionState | null = null;
const MAX_PHRASES = 32;
const MAX_PHRASE_CHARS = 64;

const SUGGESTED_PHRASES = [
  "stop",
  "cancel",
  "stop the music",
  "never mind",
  "that's enough",
] as const;

function normalizePhrase(value: string): string {
  return value.trim().replace(/-/g, " ").replace(/\s+/g, " ").toLowerCase();
}

function codePointLength(value: string): number {
  return [...value].length;
}

interface PhraseProfileEditorProps {
  profile?: SpeechPhraseProfile | null;
  /** App-selected active profile ID, or null when none is selected. */
  activeId?: string | null;
}

export function PhraseProfileEditor({
  profile = null,
  activeId = null,
}: PhraseProfileEditorProps) {
  const isNew = profile === null;
  const [rows, setRows] = useState<string[]>(() =>
    profile && profile.phrases.length > 0 ? [...profile.phrases] : [""],
  );
  const [revision, setRevision] = useState(0);
  const [state, action, pending] = useActionState(
    async (previous: ActionState | null, formData: FormData): Promise<ActionState> => {
      const result = await saveOrDeleteSpeechProfile(previous, formData);
      if (isNew && result.success && formData.get("intent") === "save") {
        setRows([""]);
        setRevision((current) => current + 1);
      }
      return result;
    },
    initialState,
  );

  const nonEmpty = rows.filter((row) => row.trim().length > 0);
  const normalizedRows = nonEmpty.map(normalizePhrase);
  const duplicates = new Set(
    normalizedRows.filter((value, index) => normalizedRows.indexOf(value) !== index),
  );
  const suggestionSet = new Set(normalizedRows);
  const active = profile !== null && activeId === profile.id;

  function updateRow(index: number, value: string) {
    setRows((current) => current.map((row, rowIndex) => (rowIndex === index ? value : row)));
  }

  function addRow() {
    setRows((current) => (current.length >= MAX_PHRASES ? current : [...current, ""]));
  }

  function removeRow(index: number) {
    setRows((current) => {
      if (current.length <= 1) return [""];
      return current.filter((_, rowIndex) => rowIndex !== index);
    });
  }

  function moveRow(index: number, direction: -1 | 1) {
    setRows((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const from = next[index];
      const to = next[target];
      if (from === undefined || to === undefined) return current;
      next[index] = to;
      next[target] = from;
      return next;
    });
  }

  function addSuggestion(phrase: string) {
    setRows((current) => {
      const values = current.filter((row) => row.trim().length > 0);
      if (values.length >= MAX_PHRASES) return current;
      if (values.some((row) => normalizePhrase(row) === normalizePhrase(phrase))) return current;
      return [...current, phrase];
    });
  }

  return (
    <div
      data-profile-id={profile?.id ?? "new"}
      style={{
        border: "1px solid var(--color-border)",
        borderRadius: "var(--radius)",
        padding: "0.75rem",
        marginBottom: "0.75rem",
      }}
    >
      {active && (
        <p
          style={{
            display: "inline-block",
            margin: "0 0 0.5rem",
            padding: "0.1rem 0.45rem",
            borderRadius: "var(--radius)",
            backgroundColor: "#e7f4ec",
            color: "#1d7a3a",
            fontSize: "0.7rem",
            fontWeight: 600,
          }}
        >
          Active for new sessions
        </p>
      )}
      <form key={`${profile?.id ?? "new"}:${revision}`} action={action}>
        <input type="hidden" name="intent" value="save" />
        <div style={{ display: "grid", gap: "0.5rem" }}>
          <div>
            <label
              htmlFor={`profile-id-${profile?.id ?? "new"}`}
              style={{ display: "block", fontSize: "0.8rem" }}
            >
              ID
            </label>
            <input
              id={`profile-id-${profile?.id ?? "new"}`}
              name="id"
              defaultValue={profile?.id ?? ""}
              readOnly={!isNew}
              pattern="[a-z][a-z0-9_-]{0,31}"
              required
              style={{ ...inputStyle, backgroundColor: isNew ? undefined : "var(--color-surface)" }}
            />
            <p style={{ color: "var(--color-muted)", fontSize: "0.7rem", margin: "0.2rem 0 0" }}>
              Lowercase letters, digits, hyphens, or underscores; must start with a letter.
            </p>
          </div>
          <div>
            <label
              htmlFor={`profile-label-${profile?.id ?? "new"}`}
              style={{ display: "block", fontSize: "0.8rem" }}
            >
              Label
            </label>
            <input
              id={`profile-label-${profile?.id ?? "new"}`}
              name="label"
              defaultValue={profile?.label ?? ""}
              maxLength={64}
              required
              style={inputStyle}
            />
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem" }}>
            <input type="checkbox" name="enabled" defaultChecked={profile?.enabled ?? true} />
            Enabled
          </label>

          <fieldset style={{ border: "none", margin: 0, padding: 0 }}>
            <legend style={{ fontSize: "0.8rem", padding: 0 }}>
              Phrases ({nonEmpty.length}/{MAX_PHRASES})
            </legend>
            <p style={{ color: "var(--color-muted)", fontSize: "0.7rem", margin: "0.2rem 0 0.4rem" }}>
              One full phrase per row, including multi-word phrases. Detection is OR over the list;
              the first configured match wins, so put longer or more specific phrases first.
            </p>
            {rows.map((row, index) => {
              const length = codePointLength(row);
              return (
                <div
                  key={`${profile?.id ?? "new"}:${revision}:${index}`}
                  style={{ display: "flex", flexWrap: "wrap", gap: "0.35rem", alignItems: "center", marginBottom: "0.35rem" }}
                >
                  <input
                    id={`profile-phrase-${profile?.id ?? "new"}-${index}`}
                    aria-label={`Phrase ${index + 1}`}
                    name="phrases"
                    value={row}
                    onChange={(event) =>
                      updateRow(index, truncateCodePoints(event.target.value, MAX_PHRASE_CHARS))
                    }
                    style={{ ...inputStyle, flex: "1 1 12rem", minWidth: 0 }}
                  />
                  <span
                    aria-label={`Phrase ${index + 1} character count`}
                    style={{
                      minWidth: "2.6rem",
                      textAlign: "right",
                      fontSize: "0.7rem",
                      color: length >= MAX_PHRASE_CHARS ? "#c0392b" : "var(--color-muted)",
                    }}
                  >
                    {length}/{MAX_PHRASE_CHARS}
                  </span>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => moveRow(index, -1)}
                    disabled={index === 0}
                    aria-label={`Move phrase ${index + 1} up`}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => moveRow(index, 1)}
                    disabled={index === rows.length - 1}
                    aria-label={`Move phrase ${index + 1} down`}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => removeRow(index)}
                    aria-label={`Remove phrase ${index + 1}`}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="btn btn-outline"
              onClick={addRow}
              disabled={rows.length >= MAX_PHRASES}
            >
              Add phrase
            </button>
            {duplicates.size > 0 && (
              <p style={{ color: "#a65d00", fontSize: "0.72rem", margin: "0.35rem 0 0" }}>
                Duplicate or equivalent phrases are present; the service rejects them. Duplicates
                are compared after trimming, lowercasing, and normalizing hyphens.
              </p>
            )}
          </fieldset>

          <details>
            <summary style={{ fontSize: "0.8rem", cursor: "pointer" }}>Suggested phrases</summary>
            <p style={{ color: "var(--color-muted)", fontSize: "0.7rem", margin: "0.35rem 0" }}>
              Suggestions only; nothing is added automatically. A phrase is appended once when it is
              not already present.
            </p>
            <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
              {SUGGESTED_PHRASES.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="btn btn-outline"
                  onClick={() => addSuggestion(suggestion)}
                  disabled={
                    nonEmpty.length >= MAX_PHRASES || suggestionSet.has(normalizePhrase(suggestion))
                  }
                  aria-label={`Add suggested phrase "${suggestion}"`}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </details>

          <p style={{ color: "var(--color-muted)", fontSize: "0.7rem", margin: 0 }}>
            Up to 32 phrases, 64 characters each, using letters, digits, spaces, and apostrophes.
            Hyphens normalize to spaces; multi-word phrases match as a consecutive whole-word
            sequence. The service owns the full grammar and rejects invalid content. Disabled
            profiles may be saved with no phrases; enabling requires at least one.
          </p>
        </div>
        <button type="submit" className="btn btn-primary" style={{ marginTop: "0.5rem" }} disabled={pending}>
          {pending ? "Saving..." : "Save profile"}
        </button>
        <ActionMessage state={state} successText="Profile saved." />
      </form>

      {profile !== null && (
        <form
          action={action}
          style={{ marginTop: "0.5rem" }}
          onSubmit={(event) => {
            if (!window.confirm(`Delete profile "${profile.id}"?`)) event.preventDefault();
          }}
        >
          <input type="hidden" name="intent" value="delete" />
          <input type="hidden" name="id" value={profile.id} />
          <button type="submit" className="btn btn-outline" disabled={pending}>
            Delete profile
          </button>
        </form>
      )}
    </div>
  );
}
