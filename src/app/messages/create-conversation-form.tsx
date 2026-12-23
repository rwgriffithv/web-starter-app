"use client";

import { useState } from "react";
import type { MessageGroupLabelConfig } from "@/lib/message-labels";
import type { MessageFormActionState } from "@/app/messages/action-state";
import { createConversationAction } from "./actions";

export interface CreateConversationFormProps {
  groups: MessageGroupLabelConfig[];
  defaultMemberLimit?: number;
}

function isRedirectError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}

export function CreateConversationForm({
  groups,
  defaultMemberLimit,
}: CreateConversationFormProps) {
  const [state, setState] = useState<MessageFormActionState | null>(null);
  const [pending, setPending] = useState(false);
  const [clientKey, setClientKey] = useState("");
  const [label, setLabel] = useState(groups[0]?.label ?? "");
  const [displayName, setDisplayName] = useState("");
  const [contentProtection, setContentProtection] = useState("plaintext");
  const [initialMembers, setInitialMembers] = useState("");
  const [memberLimit, setMemberLimit] = useState(String(defaultMemberLimit ?? 20));

  function rotateClientKey() {
    setClientKey(crypto.randomUUID());
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setState(null);
    try {
      const formData = new FormData(event.currentTarget);
      if (!clientKey) {
        const generated = crypto.randomUUID();
        setClientKey(generated);
        formData.set("clientKey", generated);
      }
      const result = await createConversationAction(null, formData);
      setState(result);
      if (result.regenerateKey) rotateClientKey();
    } catch (error) {
      if (isRedirectError(error)) throw error;
      setState({
        success: false,
        error: "The conversation could not be created. Try again.",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="message-form" onSubmit={handleSubmit}>
      <input type="hidden" name="clientKey" value={clientKey} />
      <div className="form-group">
        <label htmlFor="conversation-label">Conversation type</label>
        <select
          id="conversation-label"
          name="label"
          value={label}
          onChange={(event) => {
            setLabel(event.target.value);
            rotateClientKey();
          }}
          required
        >
          {groups.map((group) => (
            <option key={group.label} value={group.label}>
              {group.displayName} ({group.kind})
            </option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label htmlFor="conversation-name">Conversation name</label>
        <input
          id="conversation-name"
          name="displayName"
          type="text"
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
            rotateClientKey();
          }}
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor="conversation-protection">Content protection</label>
        <select
          id="conversation-protection"
          name="contentProtection"
          value={contentProtection}
          onChange={(event) => {
            setContentProtection(event.target.value);
            rotateClientKey();
          }}
          required
        >
          <option value="plaintext">Plaintext (server-readable)</option>
          <option value="managed">Managed encryption (app-held key)</option>
          <option value="e2ee">End-to-end encrypted (private; requires setup)</option>
        </select>
        <p className="message-help">
          Content protection is immutable for the conversation. End-to-end encryption requires every
          participant to set up encryption in Message settings first and keeps the membership fixed.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="conversation-members">Initial members (optional for non-encrypted)</label>
        <textarea
          id="conversation-members"
          name="initialMembers"
          rows={2}
          value={initialMembers}
          onChange={(event) => {
            setInitialMembers(event.target.value);
            rotateClientKey();
          }}
        />
        <p className="message-help">Enter usernames separated by commas or new lines.</p>
      </div>
      <div className="form-group">
        <label htmlFor="conversation-limit">Member limit</label>
        <input
          id="conversation-limit"
          name="memberLimit"
          type="number"
          min={1}
          value={memberLimit}
          onChange={(event) => {
            setMemberLimit(event.target.value);
            rotateClientKey();
          }}
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Creating..." : "Create conversation"}
      </button>
      {state?.error ? (
        <p className="message-error" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
