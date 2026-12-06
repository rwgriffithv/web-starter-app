"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import {
  AuthServiceError,
  banUser,
  createUser,
  deleteUser,
  getUser,
  issueAccountToken,
  unbanUser,
  type BanUserInput,
} from "@/lib/auth-client";
import {
  countAdminRoles,
  deleteIdentityVerification,
  deleteUserRole,
  getUserRole,
  setUserRole,
  type AppRole,
} from "@/lib/db";

export interface UserActionState {
  success: boolean;
  error?: string;
}

const UNAUTHORIZED: UserActionState = { success: false, error: "Unauthorized." };

/** Map auth-service error codes to user-facing messages (never leak internals). */
function authErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof AuthServiceError) {
    if (error.message.includes("taken")) {
      return "That username is already in use.";
    }
    if (error.status === 400 && error.message === "password_too_short") {
      return "Password must be at least 8 characters.";
    }
    if (error.status === 400 && error.message === "invalid_username") {
      return "Username must be 3-254 characters (letters, numbers, and . _ @ + -).";
    }
    if (error.status === 404) {
      return "User not found.";
    }
  }
  return fallback;
}

function revalidateUsers() {
  revalidatePath("/admin/users");
  revalidatePath("/admin");
}

export async function createUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const username = String(formData.get("username") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const roleRaw = String(formData.get("role") ?? "guest").trim();

  if (!/^[A-Za-z0-9._@+-]{3,254}$/.test(username)) {
    return {
      success: false,
      error: "Username must be 3-254 characters (letters, numbers, and . _ @ + -).",
    };
  }
  if (!name) return { success: false, error: "Name is required." };
  if (name.length > 128) return { success: false, error: "Name is too long." };
  if (password.length < 8) {
    return { success: false, error: "Password must be at least 8 characters." };
  }
  if (roleRaw !== "admin" && roleRaw !== "guest") {
    return { success: false, error: "Invalid role." };
  }
  const role: AppRole = roleRaw;

  try {
    const user = await createUser({
      username,
      name,
      password,
    });
    setUserRole(user.sub, role);
    revalidateUsers();
    return { success: true };
  } catch (error) {
    return { success: false, error: authErrorMessage(error, "Failed to create the user.") };
  }
}

export async function deleteUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };
  if (sub === actor.sub) {
    return { success: false, error: "You cannot remove your own account." };
  }
  if (getUserRole(sub) === "admin" && countAdminRoles() <= 1) {
    return { success: false, error: "Cannot remove the last admin." };
  }

  try {
    // Existence check via the management API (404 → friendly message below).
    await getUser(sub);
    await deleteUser(sub);
    deleteUserRole(sub);
    deleteIdentityVerification(sub);
    revalidateUsers();
    return { success: true };
  } catch (error) {
    return { success: false, error: authErrorMessage(error, "Failed to remove the user.") };
  }
}

export async function banUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };
  if (sub === actor.sub) {
    return { success: false, error: "You cannot ban your own account." };
  }

  const durationRaw = String(formData.get("durationSeconds") ?? "").trim();
  const duration = Number(durationRaw);
  if (!Number.isInteger(duration) || duration <= 0) {
    return { success: false, error: "Invalid ban duration." };
  }
  const input: BanUserInput = { durationSeconds: duration };
  const reason = String(formData.get("reason") ?? "").trim();
  if (reason) {
    if (reason.length > 256) return { success: false, error: "Ban reason is too long." };
    input.reason = reason;
  }

  try {
    await banUser(sub, input);
    revalidateUsers();
    return { success: true };
  } catch (error) {
    return { success: false, error: authErrorMessage(error, "Failed to ban the user.") };
  }
}

export interface VerificationLinkState {
  success: boolean;
  error?: string;
  /** Relative one-time link; shown once and never stored by the app. */
  link?: string;
}

export async function createVerificationLinkAction(
  _prevState: VerificationLinkState | null,
  formData: FormData,
): Promise<VerificationLinkState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return { success: false, error: "Unauthorized." };

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };

  try {
    // The auth service only stores the digest; this is the one time the raw
    // token exists in the app, and it is returned to the admin's browser.
    const issued = await issueAccountToken(sub, "verify", 3600);
    return { success: true, link: `/verify?token=${encodeURIComponent(issued.token)}` };
  } catch {
    return { success: false, error: "Failed to create the verification link." };
  }
}

export async function unbanUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };

  try {
    await unbanUser(sub);
    revalidateUsers();
    return { success: true };
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 409) {
      return { success: false, error: "That user is not banned." };
    }
    return { success: false, error: authErrorMessage(error, "Failed to unban the user.") };
  }
}
