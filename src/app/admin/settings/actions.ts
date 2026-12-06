"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, HOME_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { updateMediaSettings } from "@/lib/media-client";
import { setSiteConfig } from "@/lib/site-config";

export interface ActionState {
  success: boolean;
  error?: string;
}

function failure(error: unknown, fallback: string): ActionState {
  return { success: false, error: error instanceof Error ? error.message : fallback };
}

export async function updateSiteName(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const name = String(formData.get("siteName") ?? "").trim();
  if (!name) return { success: false, error: "Site name is required." };
  try {
    setSiteConfig("site_name", name);
    revalidatePath("/", "layout");
    revalidatePath("/admin/settings");
    return { success: true };
  } catch (error) {
    return failure(error, "Failed to save the site name.");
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
    revalidatePath("/admin/settings");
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
    await updateMediaSettings(patch);
    revalidatePath("/admin/settings");
    return { success: true };
  } catch (error) {
    return failure(error, "Failed to update media settings.");
  }
}
