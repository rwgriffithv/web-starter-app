"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/form";
import { isAdmin } from "@/lib/auth";
import {
  AuthServiceError,
  revokeUserSession,
  revokeUserSessions,
} from "@/lib/auth-client";

function revalidate(sub: string): void {
  revalidatePath(`/admin/users/${encodeURIComponent(sub)}/sessions`);
  revalidatePath("/admin/users");
  revalidatePath("/admin");
}

/** Revoke one of another user's sessions (admin only). */
export async function revokeUserSessionAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const sub = String(formData.get("sub") ?? "").trim();
  const sessionId = String(formData.get("sessionId") ?? "").trim();
  if (!sub || !sessionId) return { success: false, error: "Missing session." };

  try {
    await revokeUserSession(sub, sessionId);
    revalidate(sub);
    return { success: true };
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return { success: false, error: "Session not found." };
    }
    return { success: false, error: "Failed to revoke the session." };
  }
}

/** Sign another user out everywhere (admin only). */
export async function revokeAllUserSessionsAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };

  try {
    await revokeUserSessions(sub);
    revalidate(sub);
    return { success: true };
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 404) {
      return { success: false, error: "User not found." };
    }
    return { success: false, error: "Failed to revoke the user's sessions." };
  }
}
