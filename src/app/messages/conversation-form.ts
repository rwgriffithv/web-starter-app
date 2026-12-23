import {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  isMessageContentProtection,
  utf8ByteLength,
  validateMessageStructuredPayload,
  type MessageContentProtection,
  type MessageStructuredPayload,
} from "@/lib/message-crypto-protocol";

export const CONVERSATION_SUBJECT_BODY_ERROR =
  "Add a subject (1–200 UTF-8 bytes) and a message (1–16,384 UTF-8 bytes).";
export const CONVERSATION_KEY_ERROR = "The request was rejected. Check the values and try again.";
export const CONVERSATION_PROTECTION_ERROR =
  "Choose an explicit content protection mode (E2EE, managed, or plaintext).";

/** One hidden/form field value, rejecting duplicate submitted fields. */
export function singleFormString(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  return typeof values[0] === "string" ? values[0] : null;
}

/** Presence-strict optional single string field. */
export function optionalFormString(
  formData: FormData,
  name: string,
): { ok: true; value?: string } | { ok: false } {
  const values = formData.getAll(name);
  if (values.length === 0) return { ok: true };
  if (values.length !== 1 || typeof values[0] !== "string") return { ok: false };
  return { ok: true, value: values[0] };
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function isVisibleIdempotencyKey(value: string): boolean {
  const chars = Array.from(value);
  if (chars.length < 8 || chars.length > 128) return false;
  return chars.every((ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch));
}

export function explicitContentProtection(
  raw: string | null,
): MessageContentProtection | null {
  return raw !== null && isMessageContentProtection(raw) ? raw : null;
}

export interface ParsedMessageContent {
  kind: string;
  subject: string;
  body: string;
  contentProtection: MessageContentProtection;
  idempotencyKey: string;
}

export type ConversationContentValidation =
  | { ok: true; content: ParsedMessageContent }
  | { ok: false; error: string };

export function validateSubjectBody(subject: string, body: string): string | null {
  if (
    utf8ByteLength(subject) < 1 ||
    utf8ByteLength(subject) > MESSAGE_SUBJECT_MAX_BYTES ||
    utf8ByteLength(body) < 1 ||
    utf8ByteLength(body) > MESSAGE_BODY_MAX_BYTES
  ) {
    return CONVERSATION_SUBJECT_BODY_ERROR;
  }
  try {
    validateMessageStructuredPayload({ kind: "demo_note", subject, body });
  } catch (error) {
    if (error instanceof MessageProtocolError) {
      return error.code === "payload_too_large"
        ? "Message content exceeds the 65,536-byte payload limit."
        : CONVERSATION_SUBJECT_BODY_ERROR;
    }
    throw error;
  }
  return null;
}

export function parseConversationContentForm(
  formData: FormData,
  kind: string = "demo_note",
): ConversationContentValidation {
  const subject = singleFormString(formData, "subject");
  const body = singleFormString(formData, "body");
  if (subject === null || body === null) {
    return { ok: false, error: CONVERSATION_SUBJECT_BODY_ERROR };
  }
  const subjectBodyError = validateSubjectBody(subject, body);
  if (subjectBodyError !== null) return { ok: false, error: subjectBodyError };
  const idempotencyKey = singleFormString(formData, "idempotencyKey");
  if (idempotencyKey === null || !isVisibleIdempotencyKey(idempotencyKey)) {
    return { ok: false, error: CONVERSATION_KEY_ERROR };
  }
  const contentProtection = explicitContentProtection(
    singleFormString(formData, "contentProtection"),
  );
  if (contentProtection === null) {
    return { ok: false, error: CONVERSATION_PROTECTION_ERROR };
  }
  return {
    ok: true,
    content: { kind, subject, body, contentProtection, idempotencyKey },
  };
}

/** Parse an explicit field only when submitted once; returns null on absence. */
export function parseMessagePayloadInput(input: {
  kind?: string;
  subject: string;
  body: string;
}): MessageStructuredPayload {
  return validateMessageStructuredPayload({
    kind: input.kind ?? "demo_note",
    subject: input.subject,
    body: input.body,
  });
}

export function parseUsernameList(raw: string): string[] {
  return raw
    .split(/[\s,]+/u)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

/** Reject legacy sender notification/thread fields in new forms. */
export function hasLegacyMessageFields(formData: FormData): boolean {
  for (const field of ["forwardToEmail", "notifyByEmail", "threadLabel", "threadScope"]) {
    if (formData.has(field)) return true;
  }
  return false;
}
