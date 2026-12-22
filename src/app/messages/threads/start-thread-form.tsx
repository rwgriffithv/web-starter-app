"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { startThreadAction, type ThreadActionState } from "./actions";

export interface ThreadLabelChoice {
  label: string;
  displayName: string;
}

function payloadKey(label: string, subject: string, body: string): string {
  return JSON.stringify([label, subject, body]);
}

export function StartThreadForm({
  rootMessageId,
  threadScope,
  initialIdempotencyKey,
  initialSubject,
  threadLabels,
}: {
  rootMessageId: string;
  threadScope: "standalone" | "group";
  initialIdempotencyKey: string;
  initialSubject: string;
  threadLabels: ThreadLabelChoice[];
}) {
  const [threadLabel, setThreadLabel] = useState("");
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState("");
  const [hiddenKey, setHiddenKey] = useState(initialIdempotencyKey);
  const keyRef = useRef({
    key: initialIdempotencyKey,
    payload: payloadKey("", initialSubject, ""),
  });
  const [state, formAction, actionPending] = useActionState<
    ThreadActionState | null,
    FormData
  >(async (previousState, formData) => {
    const result = await startThreadAction(previousState, formData);
    if (result.regenerateKey) {
      const key = globalThis.crypto.randomUUID();
      keyRef.current = {
        key,
        payload: payloadKey(threadLabel, subject, body),
      };
      setHiddenKey(key);
    }
    return result;
  }, null);
  const [transitionPending, startTransition] = useTransition();
  const pending = actionPending || transitionPending;

  return (
    <form
      className="message-form"
      onSubmit={(event) => {
        event.preventDefault();
        const payload = payloadKey(threadLabel, subject, body);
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
      <input type="hidden" name="rootMessageId" value={rootMessageId} />
      <input type="hidden" name="threadScope" value={threadScope} />
      <div className="form-group">
        <label htmlFor="thread-start-label">Thread label</label>
        <select
          id="thread-start-label"
          name="threadLabel"
          value={threadLabel}
          onChange={(event) => setThreadLabel(event.target.value)}
        >
          <option value="">No label</option>
          {threadLabels.map((thread) => (
            <option key={thread.label} value={thread.label}>
              {thread.displayName}
            </option>
          ))}
        </select>
      </div>
      <div className="form-group">
        <label htmlFor="thread-start-subject">Subject</label>
        <input
          id="thread-start-subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
        <p className="message-help">1–200 characters.</p>
      </div>
      <div className="form-group">
        <label htmlFor="thread-start-body">First reply</label>
        <textarea
          id="thread-start-body"
          name="body"
          rows={4}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <p className="message-help">1–65,536 characters.</p>
      </div>
      <input type="hidden" name="idempotencyKey" value={hiddenKey} readOnly />
      <button type="submit" className="btn btn-outline" disabled={pending}>
        {pending ? "Starting..." : "Start thread"}
      </button>
      <p className="message-help">
        {threadScope === "group"
          ? "Starts a group thread; the first message is sent to the current group snapshot."
          : "Starts a standalone thread with the existing participants."}
      </p>
      <p className="message-status" aria-live="polite">
        {pending ? "Starting thread..." : (state?.error ?? "")}
      </p>
    </form>
  );
}
