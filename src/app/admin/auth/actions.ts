"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { updateAuthSettings } from "@/lib/auth-client";
import { logOptionalFailure } from "@/lib/observability";
import type { ActionState } from "@/components/admin/form";

export async function saveAuthSettings(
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
    await updateAuthSettings(patch);
    revalidatePath("/admin/auth");
    return { success: true };
  } catch (error) {
    logOptionalFailure("auth settings update", error);
    return { success: false, error: "Failed to update auth settings." };
  }
}
