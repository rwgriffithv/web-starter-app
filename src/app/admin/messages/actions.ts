"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import {
  getMessageSettings,
  type GcResult,
  runMessageGc,
  updateMessageSettings,
} from "@/lib/message-client";
import {
  INVALID_SETTING_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";

export interface MessageSettingsActionState {
  success: boolean;
  error?: string;
}

export interface MessageGcActionState {
  success: boolean;
  error?: string;
  result?: GcResult;
}

const INTEGER_PATTERN = /^-?\d+$/;

export async function saveMessageSettingsAction(
  _prevState: MessageSettingsActionState | null,
  formData: FormData,
): Promise<MessageSettingsActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  let settings;
  try {
    settings = await getMessageSettings();
  } catch (error) {
    return actionFailure("message settings read", error, "admin");
  }

  const definitions = new Map(
    settings.definitions.map((definition) => [definition.key, definition]),
  );
  const patch: Record<string, number> = {};

  for (const [name, raw] of formData.entries()) {
    if (name.startsWith("$ACTION_")) continue;
    if (!name.startsWith("setting_")) {
      return { success: false, error: INVALID_SETTING_MESSAGE };
    }
    if (typeof raw !== "string") {
      return { success: false, error: INVALID_SETTING_MESSAGE };
    }
    const key = name.slice("setting_".length);
    const definition = definitions.get(key);
    if (!definition) {
      return { success: false, error: INVALID_SETTING_MESSAGE };
    }
    if (!INTEGER_PATTERN.test(raw)) {
      return { success: false, error: INVALID_SETTING_MESSAGE };
    }
    const value = Number(raw);
    if (
      !Number.isSafeInteger(value) ||
      value < definition.min ||
      value > definition.max
    ) {
      return { success: false, error: INVALID_SETTING_MESSAGE };
    }
    patch[key] = value;
  }

  if (Object.keys(patch).length === 0) {
    return { success: false, error: INVALID_SETTING_MESSAGE };
  }

  try {
    await updateMessageSettings(patch);
  } catch (error) {
    return actionFailure("message settings update", error, "admin");
  }

  revalidatePath("/admin/messages");
  return { success: true };
}

export async function runMessageGcAction(
  _prevState: MessageGcActionState | null,
  _formData: FormData,
): Promise<MessageGcActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  try {
    const result = await runMessageGc();
    revalidatePath("/admin/messages");
    revalidatePath("/messages", "layout");
    return { success: true, result };
  } catch (error) {
    const failure = actionFailure("message maintenance GC", error, "gc");
    return { success: false, error: failure.error };
  }
}
