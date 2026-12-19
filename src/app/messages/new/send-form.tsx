"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { sendMessageAction, type SendMessageState } from "./actions";

interface SendFormProps {
  initialRecipient: string;
  initialSubject: string;
  canForward: boolean;
  initialIdempotencyKey: string;
}

function payloadKey(
  recipient: string,
  subject: string,
  body: string,
  forwardToEmail: boolean,
): string {
  return JSON.stringify([recipient, subject, body, forwardToEmail]);
}

export function SendForm({
  initialRecipient,
  initialSubject,
  canForward,
  initialIdempotencyKey,
}: SendFormProps) {
  const [recipient, setRecipient] = useState(initialRecipient);
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState("");
  const [forwardToEmail, setForwardToEmail] = useState(false);
  const [hiddenKey, setHiddenKey] = useState(initialIdempotencyKey);
  const keyRef = useRef({
    key: initialIdempotencyKey,
    payload: payloadKey(initialRecipient, initialSubject, "", false),
  });
  const [state, formAction, actionPending] = useActionState<SendMessageState | null, FormData>(
    async (previousState, formData) => {
      const result = await sendMessageAction(previousState, formData);
      if (result.regenerateKey) {
        const key = globalThis.crypto.randomUUID();
        keyRef.current = {
          key,
          payload: payloadKey(recipient, subject, body, forwardToEmail),
        };
        setHiddenKey(key);
      }
      return result;
    },
    null,
  );
  const [transitionPending, startTransition] = useTransition();
  const pending = actionPending || transitionPending;

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = payloadKey(recipient, subject, body, forwardToEmail);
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
  }

  return (
    <form className="message-form" onSubmit={handleSubmit}>
      <div className="form-group">
        <label htmlFor="recipient">To (username)</label>
        <input
          id="recipient"
          name="recipient"
          type="text"
          value={recipient}
          onChange={(event) => setRecipient(event.target.value)}
          autoComplete="off"
        />
      </div>
      <div className="form-group">
        <label htmlFor="subject">Subject</label>
        <input
          id="subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
          aria-describedby="subject-help"
        />
        <p id="subject-help" className="message-help">
          1–200 characters.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="body">Message</label>
        <textarea
          id="body"
          name="body"
          rows={10}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          aria-describedby="body-help"
        />
        <p id="body-help" className="message-help">
          1–65,536 characters.
        </p>
      </div>
      {canForward ? (
        <div className="form-group message-checkbox">
          <input
            id="forwardToEmail"
            name="forwardToEmail"
            type="checkbox"
            checked={forwardToEmail}
            onChange={(event) => setForwardToEmail(event.target.checked)}
          />
          <label htmlFor="forwardToEmail">Forward a copy to my email</label>
        </div>
      ) : null}
      <input type="hidden" name="idempotencyKey" value={hiddenKey} readOnly />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Sending..." : "Send message"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Sending..." : (state?.error ?? "")}
      </p>
    </form>
  );
}
