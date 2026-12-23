"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import {
  clearE2eeDraft,
  parseE2eeDraft,
  readE2eeDraftRaw,
  subscribeE2eeDraft,
} from "@/lib/message-drafts";
import {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  validateMessageStructuredPayload,
  type MessageContentProtection,
  type MessageWrapFields,
} from "@/lib/message-crypto-protocol";
import {
  assertE2eeSupport,
  encryptE2eeEnvelope,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import type { MessageFormActionState } from "@/app/messages/action-state";

export interface SecureMessageFormProps {
  action: (
    prevState: MessageFormActionState | null,
    formData: FormData,
  ) => Promise<MessageFormActionState>;
  hiddenFields?: Record<string, string>;
  effectiveProtection: MessageContentProtection;
  sourceApp: string;
  viewerAuthSub: string;
  groupId?: string | undefined;
  rootMessageId?: string | undefined;
  ownWrap?: MessageWrapFields | null | undefined;
  initialSubject?: string;
  submitLabel?: string;
  showThreadLabel?: boolean;
  threadLabels?: Array<{ label: string; displayName: string }>;
  replyToOptions?: Array<{ value: string; label: string }>;
  initialReplyToMessageId?: string | undefined;
  disabledMessage?: string | undefined;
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

function friendlyCryptoError(error: unknown): string {
  if (error instanceof MessageProtocolError) {
    if (error.code === "payload_too_large") {
      return "Message content exceeds the payload limits.";
    }
    if (error.code === "invalid_backup" || error.code === "invalid_wrap") {
      return "Your encryption key could not be opened on this device. Restore your identity in Message settings.";
    }
    if (error.code === "invalid_payload") {
      return "Check the subject and message content and try again.";
    }
  }
  return "The encrypted message could not be prepared on this device.";
}

export function SecureMessageForm({
  action,
  hiddenFields = {},
  effectiveProtection,
  sourceApp,
  viewerAuthSub,
  groupId,
  rootMessageId,
  ownWrap,
  initialSubject = "",
  submitLabel = "Send",
  showThreadLabel = false,
  threadLabels = [],
  replyToOptions = [],
  initialReplyToMessageId,
  disabledMessage,
}: SecureMessageFormProps) {
  const router = useRouter();
  const [state, setState] = useState<MessageFormActionState | null>(null);
  const [pending, setPending] = useState(false);
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [subject, setSubject] = useState(initialSubject);
  const [body, setBody] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [threadLabel, setThreadLabel] = useState("");
  const [replyToMessageId, setReplyToMessageId] = useState(() =>
    initialReplyToMessageId !== undefined &&
    replyToOptions.some((option) => option.value === initialReplyToMessageId)
      ? initialReplyToMessageId
      : "",
  );
  const domKey = idempotencyKey || reactId;
  const draftRaw = useSyncExternalStore(
    subscribeE2eeDraft,
    () => (groupId === undefined ? null : readE2eeDraftRaw(groupId)),
    () => null,
  );
  const pendingDraft = parseE2eeDraft(draftRaw);
  const [draftResolved, setDraftResolved] = useState(false);
  const restoreDraft = () => {
    if (pendingDraft === null || groupId === undefined) return;
    setSubject(pendingDraft.subject);
    setBody(pendingDraft.body);
    clearE2eeDraft(groupId);
    setDraftResolved(true);
  };
  const discardDraft = () => {
    if (groupId !== undefined) clearE2eeDraft(groupId);
    setDraftResolved(true);
  };

  if (disabledMessage !== undefined) {
    return <p className="message-notice">{disabledMessage}</p>;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setState(null);
    try {
      let contentEnvelope: string | undefined;
      if (effectiveProtection === "e2ee") {
        if (!groupId) {
          setState({ success: false, error: "End-to-end encryption requires a conversation." });
          return;
        }
        if (!ownWrap) {
          setState({
            success: false,
            error:
              "No conversation encryption key is available on this device. Finish encryption setup or ask a member to repair your key.",
          });
          return;
        }
        await assertE2eeSupport();
        const local = await loadLocalIdentity(viewerAuthSub);
        if (!local) {
          setState({
            success: false,
            error:
              "No encryption identity is stored in this browser. Restore it in Message settings first.",
          });
          return;
        }
        const payload = validateMessageStructuredPayload({ kind: "demo_note", subject, body });
        const groupKey = await unwrapGroupKey(ownWrap, local.privateIdentity);
        contentEnvelope = await encryptE2eeEnvelope(payload, groupKey, {
          sourceApp,
          groupId,
          ...(rootMessageId === undefined ? {} : { rootMessageId }),
        });
      }
      const formData = new FormData();
      for (const [key, value] of Object.entries(hiddenFields)) {
        formData.append(key, value);
      }
      let submitKey = idempotencyKey;
      if (!submitKey) {
        submitKey = crypto.randomUUID();
        setIdempotencyKey(submitKey);
      }
      formData.append("subject", subject);
      formData.append("body", body);
      formData.append("contentProtection", effectiveProtection);
      formData.append("idempotencyKey", submitKey);
      if (contentEnvelope !== undefined) {
        formData.append("contentEnvelope", contentEnvelope);
      }
      if (showThreadLabel && threadLabel !== "") formData.append("label", threadLabel);
      if (replyToOptions.length > 0 && replyToMessageId !== "") {
        formData.append("replyToMessageId", replyToMessageId);
      }
      const result = await action(null, formData);
      if (!result.success) {
        setState(result);
        if (result.regenerateKey) setIdempotencyKey(crypto.randomUUID());
        if (result.threadId) {
          router.push(`/messages/threads/${encodeURIComponent(result.threadId)}`);
        }
        return;
      }
      setState(result);
      setBody("");
      setSubject(initialSubject);
      setThreadLabel("");
      setReplyToMessageId("");
      setIdempotencyKey(crypto.randomUUID());
      if (groupId !== undefined) clearE2eeDraft(groupId);
      router.refresh();
    } catch (error) {
      if (isRedirectError(error)) return;
      setState({ success: false, error: friendlyCryptoError(error) });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="message-form" onSubmit={handleSubmit}>
      {pendingDraft !== null && !draftResolved ? (
        <div className="message-notice" role="status">
          <p>
            You composed a message that was not sent yet: starting this encrypted
            conversation had to finish encryption setup first.
          </p>
          <p className="message-meta-line">
            <strong>{pendingDraft.subject}</strong>
          </p>
          <p className="message-actions">
            <button type="button" className="btn btn-outline" onClick={restoreDraft}>
              Restore unsent message
            </button>{" "}
            <button type="button" className="btn btn-outline" onClick={discardDraft}>
              Discard
            </button>
          </p>
        </div>
      ) : null}
      <div className="form-group">
        <label htmlFor={`subject-${domKey}`}>Subject</label>
        <input
          id={`subject-${domKey}`}
          name="subject"
          type="text"
          value={subject}
          maxLength={MESSAGE_SUBJECT_MAX_BYTES}
          onChange={(event) => setSubject(event.target.value)}
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor={`body-${domKey}`}>Message</label>
        <textarea
          id={`body-${domKey}`}
          name="body"
          rows={4}
          value={body}
          maxLength={MESSAGE_BODY_MAX_BYTES}
          onChange={(event) => setBody(event.target.value)}
          required
        />
      </div>
      {showThreadLabel ? (
        <div className="form-group">
          <label htmlFor={`thread-label-${domKey}`}>Thread label (optional)</label>
          <select
            id={`thread-label-${domKey}`}
            name="label"
            value={threadLabel}
            onChange={(event) => setThreadLabel(event.target.value)}
          >
            <option value="">No label</option>
            {threadLabels.map((label) => (
              <option key={label.label} value={label.label}>
                {label.displayName}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {replyToOptions.length > 0 ? (
        <div className="form-group">
          <label htmlFor={`reply-to-${domKey}`}>Reply context (optional)</label>
          <select
            id={`reply-to-${domKey}`}
            name="replyToMessageId"
            value={replyToMessageId}
            onChange={(event) => setReplyToMessageId(event.target.value)}
          >
            <option value="">No quote context</option>
            {replyToOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <p className="message-help">Protection: {effectiveProtection}</p>
      <button type="submit" className="btn btn-primary" disabled={pending}>
        {pending ? "Sending..." : submitLabel}
      </button>
      {state?.error ? (
        <p className="message-error" role="alert">
          {state.error}
        </p>
      ) : state?.message ? (
        <p className="message-status" role="status">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
