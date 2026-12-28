"use client";

import { useActionState } from "react";
import {
  addMuteAction,
  removeMuteAction,
  savePreferencesAction,
  type PreferencesActionState,
} from "./actions";
import type { MuteCandidateView } from "./mute-candidates";

export interface MutedSenderView {
  index: number;
  label: string;
  username?: string;
}

export interface PreferencesFormsProps {
  preferences: {
    direct: boolean;
    group: boolean;
    thread: boolean;
  };
  muted: {
    direct: MutedSenderView[];
    group: MutedSenderView[];
    thread: MutedSenderView[];
  };
  candidates: {
    direct: MuteCandidateView[];
    group: MuteCandidateView[];
    thread: MuteCandidateView[];
  };
}

interface PreferencesStatusProps {
  pending: boolean;
  state: PreferencesActionState | null;
  pendingText: string;
}

function PreferencesStatus({
  pending,
  state,
  pendingText,
}: PreferencesStatusProps) {
  return (
    <p className="message-status" aria-live="polite">
      {pending ? pendingText : (state?.error ?? state?.message ?? "")}
    </p>
  );
}

interface MuteSectionProps {
  category: "direct" | "group" | "thread";
  title: string;
  description: string;
  muted: MutedSenderView[];
  candidates: MuteCandidateView[];
}

function MuteSection({
  category,
  title,
  description,
  muted,
  candidates,
}: MuteSectionProps) {
  const [addState, addAction, addPending] = useActionState<PreferencesActionState | null, FormData>(
    addMuteAction,
    null,
  );
  const [removeState, removeAction, removePending] = useActionState<
    PreferencesActionState | null,
    FormData
  >(removeMuteAction, null);

  return (
    <section className="message-section" aria-labelledby={`mute-${category}-heading`}>
      <h3 id={`mute-${category}-heading`}>{title}</h3>
      <p className="message-help">{description}</p>
      {muted.length === 0 ? (
        <p className="message-empty">No muted senders in this category.</p>
      ) : (
        <ul className="message-detail-list">
          {muted.map((entry) => (
            <li key={entry.index} className="message-detail-card">
              <span className="message-sender">{entry.label}</span>
              {entry.username ? <span> @{entry.username}</span> : null}{" "}
              <form action={removeAction} className="message-inline-form">
                <input type="hidden" name="category" value={category} />
                <input type="hidden" name="muteIndex" value={String(entry.index)} />
                <button type="submit" className="btn btn-outline" disabled={removePending}>
                  {removePending ? "Unmuting..." : "Unmute"}
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      {candidates.length === 0 ? (
        <p className="message-help">
          No visible senders are available to mute in this category yet.
        </p>
      ) : (
        <form action={addAction} className="message-inline-form">
          <input type="hidden" name="category" value={category} />
          <div className="form-group">
            <label htmlFor={`add-mute-${category}`}>Mute a sender</label>
            <select id={`add-mute-${category}`} name="candidateIndex" defaultValue="0">
              {candidates.map((candidate) => (
                <option key={candidate.index} value={String(candidate.index)}>
                  {candidate.label}
                  {candidate.username ? ` (@${candidate.username})` : ""}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn btn-outline" disabled={addPending}>
            {addPending ? "Muting..." : "Mute sender"}
          </button>
        </form>
      )}
      <PreferencesStatus
        pending={addPending || removePending}
        state={removePending ? null : addState}
        pendingText="Updating mute list..."
      />
      {removeState?.error ? (
        <p className="message-error" role="alert">
          {removeState.error}
        </p>
      ) : null}
    </section>
  );
}

export function PreferencesForms({
  preferences,
  muted,
  candidates,
}: PreferencesFormsProps) {
  const [saveState, saveAction, savePending] = useActionState<
    PreferencesActionState | null,
    FormData
  >(savePreferencesAction, null);

  return (
    <>
      <section className="message-section" aria-labelledby="notification-preferences-heading">
        <h2 id="notification-preferences-heading">Email notifications</h2>
        <p className="message-help">
          Email notifications are metadata-only: sender name, notification type, time, and an app
          link, never message content. Email requires a verified notification address.
        </p>
        <form action={saveAction} className="message-form">
          <input type="hidden" name="preferencesPresent" value="1" />
          <div className="form-group">
            <label>
              <input type="checkbox" name="direct" value="true" defaultChecked={preferences.direct} />{" "}
              Direct messages
            </label>
          </div>
          <div className="form-group">
            <label>
              <input type="checkbox" name="group" value="true" defaultChecked={preferences.group} />{" "}
              Group messages
            </label>
          </div>
          <div className="form-group">
            <label>
              <input type="checkbox" name="thread" value="true" defaultChecked={preferences.thread} />{" "}
              Thread replies
            </label>
          </div>
          <p className="message-help">
            There is no separate master switch; disabling all three categories turns notification
            emails off.
          </p>
          <button type="submit" className="btn btn-primary" disabled={savePending}>
            {savePending ? "Saving..." : "Save notification preferences"}
          </button>
          <PreferencesStatus
            pending={savePending}
            state={saveState}
            pendingText="Saving notification preferences..."
          />
        </form>
      </section>

      <MuteSection
        category="direct"
        title="Muted senders — direct"
        description="Mute specific senders from direct-message notification emails."
        muted={muted.direct}
        candidates={candidates.direct}
      />
      <MuteSection
        category="group"
        title="Muted senders — group"
        description="Mute specific senders from group-message notification emails."
        muted={muted.group}
        candidates={candidates.group}
      />
      <MuteSection
        category="thread"
        title="Muted senders — threads"
        description="Mute specific senders from thread-reply notification emails."
        muted={muted.thread}
        candidates={candidates.thread}
      />
    </>
  );
}
