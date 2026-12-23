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
import {
  MessageLabelCatalogError,
  parseMessageGroupNonAdminCap,
  parseMessageLabelCatalog,
  setMessageLabelConfig,
} from "@/lib/message-labels";

export interface MessageSettingsActionState {
  success: boolean;
  error?: string;
}

export interface MessageLabelCatalogActionState {
  success: boolean;
  error?: string;
}

const LABEL_CATALOG_FIELDS = new Set(["catalog", "nonAdminCap"]);

export async function saveMessageLabelCatalogAction(
  _prevState: MessageLabelCatalogActionState | null,
  formData: FormData,
): Promise<MessageLabelCatalogActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const fields = new Map<string, string>();
  for (const [name, raw] of formData.entries()) {
    if (name.startsWith("$ACTION_")) continue;
    if (!LABEL_CATALOG_FIELDS.has(name) || typeof raw !== "string" || fields.has(name)) {
      return { success: false, error: "Check the label catalog form values and try again." };
    }
    fields.set(name, raw);
  }
  const rawCatalog = fields.get("catalog");
  const rawCap = fields.get("nonAdminCap");
  if (rawCatalog === undefined || rawCap === undefined) {
    return { success: false, error: "Check the label catalog form values and try again." };
  }

  try {
    const catalog = parseMessageLabelCatalog(rawCatalog);
    const cap = parseMessageGroupNonAdminCap(rawCap);
    setMessageLabelConfig(catalog, cap);
  } catch (error) {
    if (error instanceof MessageLabelCatalogError) {
      return { success: false, error: error.message };
    }
    return { success: false, error: "Could not save the label catalog." };
  }

  revalidatePath("/admin/messages");
  revalidatePath("/messages/conversations");
  revalidatePath("/messages/new");
  return { success: true };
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
