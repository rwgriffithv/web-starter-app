"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/form";
import { SESSION_COOKIE, isAdmin } from "@/lib/auth";
import { AuthServiceError, revokeOtherSessions, revokeSession } from "@/lib/auth-client";

/** Revoke one of the signed-in admin's own sessions. */
export async function revokeSessionAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const sessionId = String(formData.get("sessionId") ?? "").trim();
  if (!sessionId) return { success: false, error: "Missing session." };

  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return { success: false, error: "Your session has expired. Sign in again." };

  try {
    await revokeSession(token, sessionId);
    revalidatePath("/admin/sessions");
    return { success: true };
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return { success: false, error: "Session not found." };
    }
    return { success: false, error: "Failed to revoke the session." };
  }
}

/** Revoke every session except the current one. */
export async function revokeOtherSessionsAction(
  _prevState: ActionState | null,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return { success: false, error: "Your session has expired. Sign in again." };

  try {
    await revokeOtherSessions(token);
    revalidatePath("/admin/sessions");
    return { success: true };
  } catch {
    return { success: false, error: "Failed to revoke the other sessions." };
  }
}
