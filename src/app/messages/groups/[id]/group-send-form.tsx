"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { sendGroupMessageAction, type GroupActionState } from "../actions";

export interface ThreadLabelOption {
  label: string;
  displayName: string;
}

function payloadKey(
  threadLabel: string,
  subject: string,
  body: string,
  forwardToEmail: boolean,
): string {
  return JSON.stringify([threadLabel, subject, body, forwardToEmail]);
}

export function GroupSendForm({
  groupId,
  threadOptions,
  initialIdempotencyKey,
  canForward,
  defaultForwardToEmail,
}: {
  groupId: string;
  threadOptions: ThreadLabelOption[];
  initialIdempotencyKey: string;
  canForward: boolean;
  defaultForwardToEmail: boolean;
}) {
  const [threadLabel, setThreadLabel] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [forwardToEmail, setForwardToEmail] = useState(
    canForward && defaultForwardToEmail,
  );
  const [hiddenKey, setHiddenKey] = useState(initialIdempotencyKey);
  const keyRef = useRef({
    key: initialIdempotencyKey,
    payload: payloadKey("", "", "", canForward && defaultForwardToEmail),
  });
  const [state, formAction, actionPending] = useActionState<GroupActionState | null, FormData>(
    async (previousState, formData) => {
      const result = await sendGroupMessageAction(previousState, formData);
      if (result.regenerateKey) {
        const key = globalThis.crypto.randomUUID();
        keyRef.current = {
          key,
          payload: payloadKey(threadLabel, subject, body, forwardToEmail),
        };
        setHiddenKey(key);
      }
      return result;
    },
    null,
  );
  const [transitionPending, startTransition] = useTransition();
  const pending = actionPending || transitionPending;

  return (
    <form
      className="message-form"
      onSubmit={(event) => {
        event.preventDefault();
        const payload = payloadKey(threadLabel, subject, body, forwardToEmail);
        if (payload !== keyRef.current.payload) {
          const key = globalThis.crypto.randomUUID();
          keyRef.current = { key, payload };
          setHiddenKey(key);
        }
        const formData = new FormData(event.currentTarget);
        formData.set("idempotencyKey", keyRef.current.key);
        startTransition(() => {
          formAction(formData);
        });
      }}
    >
      <input type="hidden" name="groupId" value={groupId} />
      <div className="form-group">
        <label htmlFor="group-thread-label">Thread</label>
        <select
          id="group-thread-label"
          name="threadLabel"
          value={threadLabel}
          onChange={(event) => setThreadLabel(event.target.value)}
        >
          <option value="">No thread</option>
          {threadOptions.map((option) => (
            <option key={option.label} value={option.label}>
              Start thread: {option.displayName}
            </option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label htmlFor="group-subject">Subject</label>
        <input
          id="group-subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
        <p className="message-help">1–200 characters.</p>
      </div>
      <div className="form-group">
        <label htmlFor="group-body">Message</label>
        <textarea
          id="group-body"
          name="body"
          rows={6}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <p className="message-help">1–65,536 characters.</p>
      </div>
      {canForward ? (
        <div className="form-group message-checkbox">
          <input
            id="group-forward-to-email"
            name="forwardToEmail"
            type="checkbox"
            checked={forwardToEmail}
            onChange={(event) => setForwardToEmail(event.target.checked)}
          />
          <label htmlFor="group-forward-to-email">Forward a copy to email</label>
        </div>
      ) : null}
      <input type="hidden" name="idempotencyKey" value={hiddenKey} readOnly />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Sending..." : "Send group message"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Sending..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
