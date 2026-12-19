"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { findUserByUsername } from "@/lib/auth-client";
import {
  getAddress,
  normalizeAuthError,
  sendMessage,
} from "@/lib/message-client";
import {
  isMessageEligibleUser,
  normalizeMessageUsername,
  usernameMatches,
} from "@/lib/message-recipients";
import {
  FORWARDING_INELIGIBLE_ERROR,
  RECIPIENT_GRAMMAR_ERROR,
  RECIPIENT_UNAVAILABLE_ERROR,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  SUBJECT_BODY_ERROR,
  actionFailure,
  type MessageErrorContext,
} from "../error-message";

export interface SendMessageState {
  success: boolean;
  error?: string;
  regenerateKey?: boolean;
}

const RECIPIENT_LOOKUP_TIMEOUT_MS = 3_000;

function singleString(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  const value = values[0];
  return typeof value === "string" ? value : null;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function isVisibleIdempotencyKey(value: string): boolean {
  const chars = Array.from(value);
  if (chars.length < 8 || chars.length > 128) return false;
  return chars.every(
    (ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch),
  );
}

function failureContext(context: MessageErrorContext) {
  return (operation: string, error: unknown): SendMessageState => {
    const result = actionFailure(operation, error, context);
    return {
      success: false,
      error: result.error,
      ...(result.regenerateKey ? { regenerateKey: true } : {}),
    };
  };
}

export async function sendMessageAction(
  _prevState: SendMessageState | null,
  formData: FormData,
): Promise<SendMessageState> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { success: false, error: SESSION_EXPIRED_MESSAGE };
  }

  const recipientRaw = singleString(formData, "recipient");
  const recipient = recipientRaw === null ? null : normalizeMessageUsername(recipientRaw);
  if (recipient === null) {
    return { success: false, error: RECIPIENT_GRAMMAR_ERROR };
  }

  const subject = singleString(formData, "subject");
  const body = singleString(formData, "body");
  if (
    subject === null ||
    body === null ||
    codePointLength(subject) < 1 ||
    codePointLength(subject) > 200 ||
    codePointLength(body) < 1 ||
    codePointLength(body) > 65_536
  ) {
    return { success: false, error: SUBJECT_BODY_ERROR };
  }

  const idempotencyKey = singleString(formData, "idempotencyKey");
  if (idempotencyKey === null || !isVisibleIdempotencyKey(idempotencyKey)) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }

  const forwardValues = formData.getAll("forwardToEmail");
  if (forwardValues.length > 1) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  let forwardToEmail = false;
  const forwardRaw = forwardValues[0];
  if (forwardRaw !== undefined) {
    if (typeof forwardRaw !== "string") {
      return { success: false, error: REQUEST_REJECTED_MESSAGE };
    }
    if (forwardRaw === "on" || forwardRaw === "true") forwardToEmail = true;
    else if (forwardRaw === "false" || forwardRaw === "") forwardToEmail = false;
    else return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }

  const fail = failureContext("send");

  let lookup;
  try {
    lookup = await findUserByUsername(recipient, {
      timeoutMs: RECIPIENT_LOOKUP_TIMEOUT_MS,
    });
  } catch (error) {
    const normalized = normalizeAuthError(error, "lookup");
    if (normalized.code === "not_found") {
      return { success: false, error: RECIPIENT_UNAVAILABLE_ERROR };
    }
    return fail("message recipient lookup", normalized);
  }
  if (
    lookup === null ||
    lookup.username.trim() === "" ||
    !usernameMatches(lookup, recipient)
  ) {
    return { success: false, error: RECIPIENT_UNAVAILABLE_ERROR };
  }

  let recipientSub: string;
  if (lookup.sub === user.sub) {
    recipientSub = user.sub;
  } else if (isMessageEligibleUser(lookup)) {
    recipientSub = lookup.sub;
  } else {
    return { success: false, error: RECIPIENT_UNAVAILABLE_ERROR };
  }

  if (forwardToEmail) {
    let addressState;
    try {
      addressState = await getAddress(token);
    } catch (error) {
      return fail("forwarding eligibility check", error);
    }
    if (
      addressState.address === null ||
      addressState.address === "" ||
      !addressState.verified ||
      !addressState.forwardToEmail
    ) {
      return { success: false, error: FORWARDING_INELIGIBLE_ERROR };
    }
  }

  let result;
  try {
    result = await sendMessage(token, recipientSub, {
      subject,
      body,
      idempotencyKey,
      forwardToEmail,
    });
  } catch (error) {
    return fail("send message", error);
  }

  revalidatePath("/messages");
  revalidatePath("/messages/outbox");
  revalidatePath(`/messages/outbox/${result.message.id}`);
  redirect(`/messages/outbox/${result.message.id}`);
}
