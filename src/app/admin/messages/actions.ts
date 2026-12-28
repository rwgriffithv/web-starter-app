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
  setMessageLabelConfig,
  validateMessageLabelCatalog,
  type MessageLabelCatalog,
} from "@/lib/message-labels";
import { purgeExpiredPreparedSends } from "@/lib/message-crypto-store";

export interface MessageSettingsActionState {
  success: boolean;
  error?: string;
}

export interface MessageLabelCatalogActionState {
  success: boolean;
  error?: string;
  catalog?: MessageLabelCatalog;
  nonAdminCap?: number;
}

const LABEL_CATALOG_FORM_ERROR = "Check the label catalog form values and try again.";
const LABEL_CATALOG_ROW_FIELD = /^(groups|threads)\.(0|[1-9]\d*)\.([A-Za-z]+)$/;
const GROUP_ROW_FIELDS = new Set([
  "label",
  "displayName",
  "postPolicy",
  "memberVisibility",
  "createPolicy",
  "memberLimit",
]);
const THREAD_ROW_FIELDS = new Set(["label", "displayName"]);
const REQUIRED_GROUP_ROW_FIELDS = [
  "label",
  "displayName",
  "postPolicy",
  "memberVisibility",
  "createPolicy",
] as const;
const REQUIRED_THREAD_ROW_FIELDS = ["label", "displayName"] as const;

type ParsedCatalogForm =
  | { ok: true; value: unknown; rawCap: string }
  | { ok: false };

function orderedRows(
  rows: ReadonlyMap<number, Map<string, string>>,
): Array<Map<string, string>> | null {
  const indices = [...rows.keys()].sort((left, right) => left - right);
  const ordered: Array<Map<string, string>> = [];
  for (let index = 0; index < indices.length; index += 1) {
    if (indices[index] !== index) return null;
    const row = rows.get(index);
    if (row === undefined) return null;
    ordered.push(row);
  }
  return ordered;
}

function parseStructuredCatalogForm(formData: FormData): ParsedCatalogForm {
  const seen = new Set<string>();
  const groupRows = new Map<number, Map<string, string>>();
  const threadRows = new Map<number, Map<string, string>>();
  let rawCap: string | undefined;

  for (const [name, raw] of formData.entries()) {
    if (name.startsWith("$ACTION_")) continue;
    if (typeof raw !== "string" || seen.has(name)) return { ok: false };
    seen.add(name);
    if (name === "nonAdminCap") {
      rawCap = raw;
      continue;
    }
    const match = LABEL_CATALOG_ROW_FIELD.exec(name);
    if (match === null) return { ok: false };
    const kind = match[1];
    const index = Number(match[2]);
    const field = match[3];
    if (!Number.isSafeInteger(index) || field === undefined) return { ok: false };
    if (kind === "groups") {
      if (!GROUP_ROW_FIELDS.has(field)) return { ok: false };
      const row = groupRows.get(index) ?? new Map<string, string>();
      row.set(field, raw);
      groupRows.set(index, row);
    } else {
      if (!THREAD_ROW_FIELDS.has(field)) return { ok: false };
      const row = threadRows.get(index) ?? new Map<string, string>();
      row.set(field, raw);
      threadRows.set(index, row);
    }
  }
  if (rawCap === undefined) return { ok: false };

  const orderedGroupRows = orderedRows(groupRows);
  const orderedThreadRows = orderedRows(threadRows);
  if (orderedGroupRows === null || orderedThreadRows === null) return { ok: false };

  const groups: Array<Record<string, unknown>> = [];
  for (const row of orderedGroupRows) {
    if (REQUIRED_GROUP_ROW_FIELDS.some((field) => !row.has(field))) return { ok: false };
    const label = row.get("label");
    const displayName = row.get("displayName");
    const postPolicy = row.get("postPolicy");
    const memberVisibility = row.get("memberVisibility");
    const createPolicy = row.get("createPolicy");
    if (
      label === undefined ||
      displayName === undefined ||
      postPolicy === undefined ||
      memberVisibility === undefined ||
      createPolicy === undefined
    ) {
      return { ok: false };
    }
    const rawLimit = row.get("memberLimit");
    let memberLimit: unknown;
    if (rawLimit !== undefined && rawLimit.trim() !== "") {
      const trimmed = rawLimit.trim();
      memberLimit = /^\d+$/.test(trimmed) ? Number(trimmed) : trimmed;
    }
    groups.push({
      label,
      displayName,
      postPolicy,
      memberVisibility,
      createPolicy,
      ...(memberLimit === undefined ? {} : { memberLimit }),
    });
  }

  const threads: Array<Record<string, unknown>> = [];
  for (const row of orderedThreadRows) {
    if (REQUIRED_THREAD_ROW_FIELDS.some((field) => !row.has(field))) return { ok: false };
    const label = row.get("label");
    const displayName = row.get("displayName");
    if (label === undefined || displayName === undefined) return { ok: false };
    threads.push({ label, displayName });
  }

  return { ok: true, value: { groups, threads }, rawCap };
}

export async function saveMessageLabelCatalogAction(
  _prevState: MessageLabelCatalogActionState | null,
  formData: FormData,
): Promise<MessageLabelCatalogActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const parsedForm = parseStructuredCatalogForm(formData);
  if (!parsedForm.ok) return { success: false, error: LABEL_CATALOG_FORM_ERROR };

  let catalog: MessageLabelCatalog;
  let cap: number;
  try {
    catalog = validateMessageLabelCatalog(parsedForm.value);
    cap = parseMessageGroupNonAdminCap(parsedForm.rawCap);
    setMessageLabelConfig(catalog, cap);
  } catch (error) {
    if (error instanceof MessageLabelCatalogError) {
      return { success: false, error: error.message };
    }
    return { success: false, error: "Could not save the label catalog." };
  }

  revalidatePath("/admin/messages");
  revalidatePath("/messages");
  revalidatePath("/messages/new");
  return { success: true, catalog, nonAdminCap: cap };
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
    purgeExpiredPreparedSends();
    revalidatePath("/admin/messages");
    revalidatePath("/messages", "layout");
    return { success: true, result };
  } catch (error) {
    const failure = actionFailure("message maintenance GC", error, "gc");
    return { success: false, error: failure.error };
  }
}
