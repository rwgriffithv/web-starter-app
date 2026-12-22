"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { sendThreadReplyAction, type ThreadActionState } from "../actions";

export interface ReplyCandidate {
  username: string;
  label: string;
}

function payloadKey(
  scope: string,
  recipients: string[],
  subject: string,
  body: string,
  forwardToEmail: boolean,
): string {
  return JSON.stringify([
    scope,
    [...recipients].sort(),
    subject,
    body,
    forwardToEmail,
  ]);
}

function parseExtraUsernames(raw: string): string[] {
  return raw
    .split(/[\s,]+/u)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function effectiveRecipients(selected: string[], extraRaw: string): string[] {
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const name of [...selected, ...parseExtraUsernames(extraRaw)]) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push(name);
  }
  return recipients;
}

export function ThreadReplyForm({
  threadId,
  threadScope,
  initialIdempotencyKey,
  candidates,
  canForward,
  defaultForwardToEmail,
  replyToMessageId,
  replyToSubject,
}: {
  threadId: string;
  threadScope: "standalone" | "group";
  initialIdempotencyKey: string;
  candidates: ReplyCandidate[];
  canForward: boolean;
  defaultForwardToEmail: boolean;
  replyToMessageId?: string;
  replyToSubject?: string;
}) {
  const [scope, setScope] = useState<"all" | "specific">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [extraRecipients, setExtraRecipients] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [forwardToEmail, setForwardToEmail] = useState(
    canForward && defaultForwardToEmail,
  );
  const [hiddenKey, setHiddenKey] = useState(initialIdempotencyKey);
  const keyRef = useRef({
    key: initialIdempotencyKey,
    payload: payloadKey("all", [], "", "", canForward && defaultForwardToEmail),
  });
  const [state, formAction, actionPending] = useActionState<ThreadActionState | null, FormData>(
    async (previousState, formData) => {
      const result = await sendThreadReplyAction(previousState, formData);
      if (result.regenerateKey) {
        const key = globalThis.crypto.randomUUID();
        const recipients = scope === "specific" ? effectiveRecipients(selected, extraRecipients) : [];
        keyRef.current = {
          key,
          payload: payloadKey(scope, recipients, subject, body, forwardToEmail),
        };
        setHiddenKey(key);
      }
      if (result.success) {
        setBody("");
        setSelected([]);
        setExtraRecipients("");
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
        const recipients = scope === "specific" ? effectiveRecipients(selected, extraRecipients) : [];
        const payload = payloadKey(scope, recipients, subject, body, forwardToEmail);
        if (payload !== keyRef.current.payload) {
          const key = globalThis.crypto.randomUUID();
          keyRef.current = { key, payload };
          setHiddenKey(key);
        }
        const formData = new FormData(event.currentTarget);
        formData.set("idempotencyKey", keyRef.current.key);
        formData.delete("recipients");
        if (scope === "specific") {
          for (const recipient of recipients) formData.append("recipients", recipient);
        }
        startTransition(() => {
          formAction(formData);
        });
      }}
    >
      <input type="hidden" name="threadId" value={threadId} />
      <input type="hidden" name="threadScope" value={threadScope} />
      {replyToMessageId ? (
        <input type="hidden" name="replyToMessageId" value={replyToMessageId} />
      ) : null}
      {replyToMessageId ? (
        <p className="message-help">
          Replying to: {replyToSubject ?? "selected message"}
        </p>
      ) : null}
      <div className="form-group">
        <label htmlFor="thread-reply-scope">Recipients</label>
        <select
          id="thread-reply-scope"
          name="scope"
          value={scope}
          onChange={(event) => setScope(event.target.value === "specific" ? "specific" : "all")}
        >
          {threadScope === "group" ? (
            <>
              <option value="all">Reply to group</option>
              {candidates.length > 0 ? (
                <option value="specific">Reply to selected members (this message only)</option>
              ) : null}
            </>
          ) : (
            <>
              <option value="all">Reply to thread participants</option>
              {candidates.length > 0 ? (
                <option value="specific">Add participants</option>
              ) : null}
            </>
          )}
        </select>
        <p className="message-help">
          {threadScope === "group"
            ? "Reply to group targets the current group snapshot. Selected members receive only this message; the group roster is unchanged and the next reply to the group still targets the full current group."
            : "Selected participants are added to this thread and receive this reply; future replies to the thread include them."}
        </p>
      </div>
      {scope === "specific" ? (
        <fieldset className="form-group">
          <legend>
            {threadScope === "group"
              ? "Reply to selected members (this message only)"
              : "Add participants"}
          </legend>
          {candidates.map((candidate) => {
            const checked = selected.includes(candidate.username);
            return (
              <label key={candidate.username} className="message-checkbox">
                <input
                  type="checkbox"
                  name="recipients"
                  value={candidate.username}
                  checked={checked}
                  onChange={(event) => {
                    setSelected((current) =>
                      event.target.checked
                        ? [...current, candidate.username]
                        : current.filter((item) => item !== candidate.username),
                    );
                  }}
                />
                <span>{candidate.label}</span>
              </label>
            );
          })}
          <div className="form-group">
            <label htmlFor="thread-reply-extra-members">
              Usernames not listed (optional)
            </label>
            <input
              id="thread-reply-extra-members"
              type="text"
              value={extraRecipients}
              onChange={(event) => setExtraRecipients(event.target.value)}
            />
            <p className="message-help">
              Separate multiple exact usernames with commas or spaces.
              {threadScope === "group"
                ? " Selected members must be active members of this group."
                : ""}
            </p>
          </div>
        </fieldset>
      ) : null}
      <div className="form-group">
        <label htmlFor="thread-reply-subject">Subject</label>
        <input
          id="thread-reply-subject"
          name="subject"
          type="text"
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
        <p className="message-help">1–200 characters.</p>
      </div>
      <div className="form-group">
        <label htmlFor="thread-reply-body">Reply</label>
        <textarea
          id="thread-reply-body"
          name="body"
          rows={5}
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
        <p className="message-help">1–65,536 characters.</p>
      </div>
      {canForward ? (
        <div className="form-group message-checkbox">
          <input
            id="thread-reply-forward"
            name="forwardToEmail"
            type="checkbox"
            checked={forwardToEmail}
            onChange={(event) => setForwardToEmail(event.target.checked)}
          />
          <label htmlFor="thread-reply-forward">Forward a copy to email</label>
        </div>
      ) : null}
      <input type="hidden" name="idempotencyKey" value={hiddenKey} readOnly />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Sending..." : "Send reply"}
      </button>
      <p className="message-status" aria-live="polite">
        {pending ? "Sending reply..." : (state?.error ?? state?.message ?? "")}
      </p>
    </form>
  );
}
