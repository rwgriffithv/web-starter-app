"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/form";
import { ACCESS_COOKIE, isAdmin } from "@/lib/auth";
import { AuthServiceError, revokeSession } from "@/lib/auth-client";

/** Revoke one of the signed-in admin's own refresh families. */
export async function revokeSessionAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const familyId = String(formData.get("familyId") ?? "").trim();
  if (!familyId) return { success: false, error: "Missing session." };

  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return { success: false, error: "Your session has expired. Sign in again." };

  try {
    await revokeSession(token, familyId);
    revalidatePath("/admin/sessions");
    return { success: true };
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return { success: false, error: "Session not found." };
    }
    return { success: false, error: "Failed to revoke the session." };
  }
}
