"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { SITE_NAME_MAX_LENGTH } from "@/lib/config";
import { setSiteConfig } from "@/lib/site-config";
import { logOptionalFailure } from "@/lib/observability";
import type { ActionState } from "@/components/admin/form";

export async function updateSiteName(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const name = String(formData.get("siteName") ?? "").trim();
  if (!name) return { success: false, error: "Site name is required." };
  if (name.length > SITE_NAME_MAX_LENGTH) {
    return { success: false, error: `Site name must be ${SITE_NAME_MAX_LENGTH} characters or fewer.` };
  }
  try {
    setSiteConfig("site_name", name);
    revalidatePath("/", "layout");
    revalidatePath("/admin/settings");
    return { success: true };
  } catch (error) {
    logOptionalFailure("site name update", error);
    return { success: false, error: "Failed to save the site name." };
  }
}
