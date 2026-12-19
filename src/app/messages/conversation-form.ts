import { randomUUID } from "node:crypto";

export const CONVERSATION_SUBJECT_BODY_ERROR =
  "Add a subject (1–200 characters) and a message (1–65,536 characters).";
export const CONVERSATION_KEY_ERROR = "The request was rejected. Check the values and try again.";
export const CONVERSATION_FORWARD_ERROR = "The forwarding choice was invalid. Try again.";

export function newConversationIdempotencyKey(): string {
  return randomUUID();
}

/** One hidden/form field value, rejecting duplicate submitted fields. */
export function singleFormString(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  return typeof values[0] === "string" ? values[0] : null;
}

export function formStrings(formData: FormData, name: string): string[] {
  const out: string[] = [];
  for (const value of formData.getAll(name)) {
    if (typeof value !== "string") return [];
    out.push(value);
  }
  return out;
}

export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function isVisibleIdempotencyKey(value: string): boolean {
  const chars = Array.from(value);
  if (chars.length < 8 || chars.length > 128) return false;
  return chars.every((ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch));
}

export interface ConversationContentInput {
  kind: string;
  subject: string;
  body: string;
  idempotencyKey: string;
  forwardToEmail: boolean;
}

export type ConversationContentValidation =
  | { ok: true; content: ConversationContentInput }
  | { ok: false; error: string };

export function parseConversationContentForm(
  formData: FormData,
  kind: string = "demo_note",
): ConversationContentValidation {
  const subject = singleFormString(formData, "subject");
  const body = singleFormString(formData, "body");
  if (
    subject === null ||
    body === null ||
    codePointLength(subject) < 1 ||
    codePointLength(subject) > 200 ||
    codePointLength(body) < 1 ||
    codePointLength(body) > 65_536
  ) {
    return { ok: false, error: CONVERSATION_SUBJECT_BODY_ERROR };
  }
  const idempotencyKey = singleFormString(formData, "idempotencyKey");
  if (idempotencyKey === null || !isVisibleIdempotencyKey(idempotencyKey)) {
    return { ok: false, error: CONVERSATION_KEY_ERROR };
  }
  const forwardValues = formData.getAll("forwardToEmail");
  if (forwardValues.length > 1) return { ok: false, error: CONVERSATION_FORWARD_ERROR };
  let forwardToEmail = false;
  const raw = forwardValues[0];
  if (raw !== undefined) {
    if (typeof raw !== "string") return { ok: false, error: CONVERSATION_FORWARD_ERROR };
    if (raw === "on" || raw === "true") forwardToEmail = true;
    else if (raw === "false" || raw === "") forwardToEmail = false;
    else return { ok: false, error: CONVERSATION_FORWARD_ERROR };
  }
  return {
    ok: true,
    content: { kind, subject, body, idempotencyKey, forwardToEmail },
  };
}

export function parseUsernameList(raw: string): string[] {
  return raw
    .split(/[\s,]+/u)
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}
