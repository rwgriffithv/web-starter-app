"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, HOME_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { getMediaSettings, MediaServiceError, updateMediaSettings } from "@/lib/media-client";
import { logOptionalFailure } from "@/lib/observability";
import type { ActionState } from "@/components/admin/form";

const AMBIGUOUS_TIMEOUT =
  "The media service timed out. The change may have been applied; refresh to check.";

function failure(error: unknown, fallback: string): ActionState {
  if (error instanceof MediaServiceError && error.timedOut) {
    return { success: false, error: AMBIGUOUS_TIMEOUT };
  }
  logOptionalFailure("media action", error);
  return { success: false, error: fallback };
}

async function settingsApplied(patch: Record<string, number>): Promise<boolean> {
  try {
    const current = await getMediaSettings();
    return Object.entries(patch).every(([key, value]) => current.settings[key] === value);
  } catch (error) {
    // A read that also fails cannot confirm the write.
    logOptionalFailure("media settings confirmation", error);
    return false;
  }
}

export async function clearBackground(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const target = formData.get("target");
  if (target !== "home" && target !== "admin") {
    return { success: false, error: "Invalid background target." };
  }
  const key = target === "admin" ? ADMIN_BACKGROUND_KEY : HOME_BACKGROUND_KEY;
  try {
    await setBackground(key, null);
    revalidatePath("/");
    revalidatePath("/admin");
    revalidatePath("/admin/media");
    return { success: true };
  } catch (error) {
    return failure(error, "Failed to remove the background.");
  }
}

export async function saveMediaSettings(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const patch: Record<string, number> = {};
  const invalid: string[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("setting_")) continue;
    const raw = String(value).trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed)) {
      invalid.push(key.slice("setting_".length));
      continue;
    }
    patch[key.slice("setting_".length)] = parsed;
  }
  if (invalid.length > 0) {
    return { success: false, error: `Invalid value for: ${invalid.join(", ")}.` };
  }
  if (Object.keys(patch).length === 0) {
    return { success: false, error: "No settings provided." };
  }
  try {
    await updateMediaSettings(patch);
    revalidatePath("/admin/media");
    return { success: true };
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut && (await settingsApplied(patch))) {
      revalidatePath("/admin/media");
      return { success: true };
    }
    return failure(error, "Failed to update media settings.");
  }
}
