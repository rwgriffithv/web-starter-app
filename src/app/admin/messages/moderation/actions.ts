"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  replaceModerationLexicon,
  revokeModerationWarning,
} from "@/lib/message-client";
import {
  INVALID_LEXICON_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import { parseModerationBlockList } from "@/lib/message-moderation";

export interface ModerationBlockWordsActionState {
  success: boolean;
  error?: string;
}

export interface ModerationRevokeActionState {
  success: boolean;
  error?: string;
}

function singleFormField(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  return typeof values[0] === "string" ? values[0] : null;
}

function revalidateModerationPaths() {
  revalidatePath("/admin/messages/moderation");
  revalidatePath("/admin/users");
  revalidatePath("/messages", "layout");
}

export async function saveModerationBlockWordsAction(
  _prevState: ModerationBlockWordsActionState | null,
  formData: FormData,
): Promise<ModerationBlockWordsActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const actor = await getCurrentUser();
  if (!actor) return { success: false, error: "Unauthorized." };

  for (const [name, raw] of formData.entries()) {
    if (name.startsWith("$ACTION_")) continue;
    if (
      (name !== "expectedRevision" && name !== "terms") ||
      typeof raw !== "string"
    ) {
      return { success: false, error: REQUEST_REJECTED_MESSAGE };
    }
  }
  const rawRevision = singleFormField(formData, "expectedRevision");
  const rawTerms = singleFormField(formData, "terms");
  if (rawRevision === null || rawTerms === null) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  if (!/^[1-9]\d*$/.test(rawRevision)) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const expectedRevision = Number(rawRevision);
  if (!Number.isSafeInteger(expectedRevision)) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const terms = parseModerationBlockList(rawTerms);
  if (terms === null) {
    return { success: false, error: INVALID_LEXICON_MESSAGE };
  }

  try {
    await replaceModerationLexicon({
      expectedRevision,
      terms,
      actorAuthSub: actor.sub,
    });
  } catch (error) {
    return actionFailure("moderation lexicon save", error, "admin");
  }
  revalidateModerationPaths();
  revalidatePath("/admin/messages");
  return { success: true };
}

export async function revokeModerationWarningAction(
  _prevState: ModerationRevokeActionState | null,
  formData: FormData,
): Promise<ModerationRevokeActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const actor = await getCurrentUser();
  if (!actor) return { success: false, error: "Unauthorized." };

  const sub = singleFormField(formData, "sub");
  const warningId = singleFormField(formData, "warningId");
  if (
    sub === null ||
    warningId === null ||
    sub.length === 0 ||
    sub.length > 128 ||
    warningId.length === 0 ||
    warningId.length > 128
  ) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }

  try {
    await revokeModerationWarning(sub, warningId, { actorAuthSub: actor.sub });
  } catch (error) {
    return actionFailure("moderation warning revoke", error, "admin");
  }
  revalidateModerationPaths();
  revalidatePath("/admin");
  return { success: true };
}
