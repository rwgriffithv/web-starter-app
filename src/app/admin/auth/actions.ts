"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { updateAuthSettings } from "@/lib/auth-client";
import type { ActionState } from "@/components/admin/form";

export async function saveAuthSettings(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const patch: Record<string, number> = {};
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("setting_")) continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      patch[key.slice("setting_".length)] = parsed;
    }
  }
  if (Object.keys(patch).length === 0) {
    return { success: false, error: "No settings provided." };
  }
  try {
    await updateAuthSettings(patch);
    revalidatePath("/admin/auth");
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update auth settings.",
    };
  }
}
