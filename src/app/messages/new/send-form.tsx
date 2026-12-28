"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { MessageFormActionState } from "@/app/messages/action-state";
import { saveE2eeDraft } from "@/lib/message-drafts";
import { sendDirectMessageAction } from "./actions";

function isRedirectError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}

interface SendMessageFormProps {
  viewerReady: boolean;
}

export function SendMessageForm({ viewerReady }: SendMessageFormProps) {
  const router = useRouter();
  const [state, setState] = useState<MessageFormActionState | null>(null);
  const [pending, setPending] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [clientKey, setClientKey] = useState("");
  const [recipients, setRecipients] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [contentProtection, setContentProtection] = useState("plaintext");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  function rotateKeys() {
    setIdempotencyKey(crypto.randomUUID());
    setClientKey(crypto.randomUUID());
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setState(null);
    try {
      const formData = new FormData(event.currentTarget);
      if (!idempotencyKey) {
        const generated = crypto.randomUUID();
        setIdempotencyKey(generated);
        formData.set("idempotencyKey", generated);
      }
      if (!clientKey) {
        const generated = crypto.randomUUID();
        setClientKey(generated);
        formData.set("clientKey", generated);
      }
      const result = await sendDirectMessageAction(null, formData);
      if (result.redirectTo !== undefined) {
        if (result.groupId !== undefined && contentProtection === "e2ee") {
          saveE2eeDraft(result.groupId, { subject, body });
        }
        router.push(result.redirectTo);
        return;
      }
      setState(result);
      if (result.regenerateKey) rotateKeys();
    } catch (error) {
      if (isRedirectError(error)) throw error;
      setState({
        success: false,
        error: "The conversation could not be started. Try again.",
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="message-form" onSubmit={handleSubmit}>
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <input type="hidden" name="clientKey" value={clientKey} />
      <div className="form-group">
        <label htmlFor="new-recipients">Recipients (usernames)</label>
        <textarea
          id="new-recipients"
          name="recipients"
          rows={2}
          placeholder="alice, bob"
          value={recipients}
          onChange={(event) => {
            setRecipients(event.target.value);
            rotateKeys();
          }}
          required
        />
        <p className="message-help">Enter one or more usernames separated by commas or new lines.</p>
      </div>
      <div className="form-group">
        <label htmlFor="new-display-name">Conversation title (optional)</label>
        <input
          id="new-display-name"
          name="displayName"
          type="text"
          placeholder="Default direct conversation title"
          value={displayName}
          onChange={(event) => {
            setDisplayName(event.target.value);
            rotateKeys();
          }}
        />
      </div>
      <div className="form-group">
        <label htmlFor="new-protection">Content protection</label>
        <select
          id="new-protection"
          name="contentProtection"
          value={contentProtection}
          onChange={(event) => {
            setContentProtection(event.target.value);
            rotateKeys();
          }}
          required
        >
          <option value="plaintext">Plaintext (server-readable)</option>
          <option value="managed">Managed encryption (app-held key)</option>
          <option value="e2ee">End-to-end encrypted (private; requires setup)</option>
        </select>
        <p className="message-help">
          Choose deliberately: content protection is fixed for the conversation. End-to-end
          encryption is the most private option; every participant must finish encryption setup
          before the conversation can receive messages, and membership is fixed.
        </p>
        {!viewerReady ? (
          <p className="message-notice">
            Your encryption identity and backup are not ready yet. Finish E2EE setup in Message
            settings before choosing end-to-end encryption.
          </p>
        ) : null}
      </div>
      <div className="form-group">
        <label htmlFor="new-subject">Subject</label>
        <input
          id="new-subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => {
            setSubject(event.target.value);
            rotateKeys();
          }}
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor="new-body">Message</label>
        <textarea
          id="new-body"
          name="body"
          rows={5}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
            rotateKeys();
          }}
          required
        />
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Starting direct message..." : "Start direct message"}
      </button>
      {state?.error ? (
        <p className="message-error" role="alert">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
