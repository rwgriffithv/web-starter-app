"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import {
  AuthServiceError,
  banUser,
  createUser,
  deleteUser,
  getAuthConfig,
  getUser,
  issueAccountToken,
  purgeUser,
  unbanUser,
  type BanUserInput,
  type IdentityUser,
} from "@/lib/auth-client";
import { countUsableAdmins, isUsableIdentity } from "@/lib/admin-roster";
import { logServerFailure } from "@/lib/observability";
import {
  deleteIdentityVerification,
  deleteUserRole,
  getUserRole,
  setUserRole,
  type AppRole,
} from "@/lib/db";
import { banError, removalError } from "@/lib/user-rules";
import {
  banUserFromMessaging as banUserFromMessagingClient,
  createModerationWarning as createModerationWarningClient,
  unbanUserFromMessaging as unbanUserFromMessagingClient,
} from "@/lib/message-client";
import {
  INVALID_BAN_DURATION_MESSAGE,
  INVALID_MODERATION_REASON_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  moderationBanSelfError,
  moderationWarningSelfError,
  parseModerationBanDurationInput,
  parseModerationReasonInput,
} from "@/lib/message-moderation";

export interface UserActionState {
  success: boolean;
  error?: string;
}

const UNAUTHORIZED: UserActionState = { success: false, error: "Unauthorized." };

// Admin removals are rare. Serialize app-initiated ones in this process so two
// concurrent requests cannot both observe "two admins left" and remove both.
// Cross-process/out-of-band changes still race; the live check below shrinks
// that window and fails closed when the auth service is unavailable.
let adminRemovalQueue: Promise<unknown> = Promise.resolve();

function serializeAdminRemoval<T>(task: () => Promise<T>): Promise<T> {
  const run = adminRemovalQueue.then(task, task);
  adminRemovalQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Map auth-service error codes to user-facing messages (never leak internals). */
function authErrorMessage(error: unknown, fallback: string, passwordMinLength: number | null): string {
  if (error instanceof AuthServiceError) {
    if (error.status === 409 && error.message === "username_reserved") {
      return "That username belongs to a deleted account. Permanently delete it from Deleted accounts before reusing it.";
    }
    if (error.message.includes("taken")) {
      return "That username is already in use.";
    }
    if (error.status === 400 && error.message === "password_too_short") {
      return passwordMinLength === null
        ? "Password does not meet the minimum length."
        : `Password must be at least ${passwordMinLength} characters.`;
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
  revalidatePath("/admin/users/deleted");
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

  // The auth service owns the password policy. Read it at the boundary so the
  // local check and message match the configured minimum (one extra request
  // per account creation; the form already does the same read for its hint).
  let passwordMinLength: number | null = null;
  try {
    passwordMinLength = (await getAuthConfig()).passwordMinLength;
  } catch (error) {
    // Let the auth service enforce its policy if the config read fails.
    logServerFailure("auth config read", error);
  }
  if (passwordMinLength !== null && password.length < passwordMinLength) {
    return {
      success: false,
      error: `Password must be at least ${passwordMinLength} characters.`,
    };
  }
  if (roleRaw !== "admin" && roleRaw !== "guest") {
    return { success: false, error: "Invalid role." };
  }
  const role: AppRole = roleRaw;

  let user: IdentityUser;
  try {
    user = await createUser({
      username,
      name,
      password,
    });
  } catch (error) {
    return {
      success: false,
      error: authErrorMessage(error, "Failed to create the user.", passwordMinLength),
    };
  }

  try {
    setUserRole(user.sub, role);
  } catch (error) {
    // The auth account already exists. Compensate with a hard purge so a
    // retry can reuse the username and the local role write is not left
    // half-applied. A pending-role table would depend on the same failing
    // SQLite write, so it would not cover this failure mode.
    try {
      await deleteUser(user.sub);
      await purgeUser(user.sub);
    } catch (compensationError) {
      console.error(
        `[admin] Failed to compensate auth account ${user.sub} after a local role-write failure.`,
        compensationError,
      );
    }
    console.error(`[admin] Local role write failed for ${user.sub}.`, error);
    return { success: false, error: "Failed to create the user." };
  }

  revalidateUsers();
  return { success: true };
}

export async function deleteUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };

  return serializeAdminRemoval(async () => {
    const targetRole = getUserRole(sub);
    // The auth service is authoritative for whether an admin can still sign
    // in. A stale local role row must not let this action remove the last
    // usable admin; banned/deleted/inactive identities do not count.
    let targetUsable = false;
    let identityChecked = false;
    if (targetRole === "admin") {
      try {
        targetUsable = isUsableIdentity(await getUser(sub));
        identityChecked = true;
      } catch (error) {
        if (error instanceof AuthServiceError && error.status === 404) {
          return { success: false, error: "User not found." };
        }
        // Fail closed: never subtract an admin we could not resolve, or a
        // transient auth error could make the last usable admin removable.
        return { success: false, error: authErrorMessage(error, "Failed to remove the user.", null) };
      }
    }
    const adminCount = targetRole === "admin" ? await countUsableAdmins() : 0;
    const ruleError = removalError(actor.sub, sub, targetRole, adminCount, targetUsable);
    if (ruleError) return { success: false, error: ruleError };

    try {
      // Existence check via the management API (404 → friendly message below).
      if (!identityChecked) await getUser(sub);
      await deleteUser(sub);
      deleteUserRole(sub);
      deleteIdentityVerification(sub);
      revalidateUsers();
      return { success: true };
    } catch (error) {
      return { success: false, error: authErrorMessage(error, "Failed to remove the user.", null) };
    }
  });
}

export async function purgeUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };

  try {
    // Hard delete the tombstone, freeing the username. The auth service only
    // allows this after a soft delete, so an active account is never destroyed
    // by this action.
    await purgeUser(sub);
  } catch (error) {
    if (error instanceof AuthServiceError && error.status === 409) {
      return {
        success: false,
        error: "That account is still active. Remove it first, then delete it permanently.",
      };
    }
    return {
      success: false,
      error: authErrorMessage(error, "Failed to delete the user permanently.", null),
    };
  }

  // Tombstones created through the management API may outlive their local
  // role/verification rows; clear any leftovers now that the identity is gone.
  deleteUserRole(sub);
  deleteIdentityVerification(sub);
  revalidateUsers();
  return { success: true };
}

export async function banUserAction(
  _prevState: UserActionState | null,
  formData: FormData,
): Promise<UserActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return UNAUTHORIZED;

  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub) return { success: false, error: "Missing user." };
  const ruleError = banError(actor.sub, sub);
  if (ruleError) return { success: false, error: ruleError };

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
    return { success: false, error: authErrorMessage(error, "Failed to ban the user.", null) };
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
    return { success: false, error: authErrorMessage(error, "Failed to unban the user.", null) };
  }
}

export interface MessageModerationActionState {
  success: boolean;
  error?: string;
}

const MODERATION_UNAUTHORIZED: MessageModerationActionState = {
  success: false,
  error: "Unauthorized.",
};

function revalidateMessageModeration() {
  revalidatePath("/admin/users");
  revalidatePath("/admin/messages/moderation");
  revalidatePath("/messages", "layout");
  revalidatePath("/admin");
}

function moderationTargetSub(formData: FormData): string | null {
  const sub = String(formData.get("sub") ?? "").trim();
  if (!sub || sub.length > 128) return null;
  return sub;
}

export async function warnUserFromMessagingAction(
  _prevState: MessageModerationActionState | null,
  formData: FormData,
): Promise<MessageModerationActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return MODERATION_UNAUTHORIZED;

  const sub = moderationTargetSub(formData);
  if (!sub) return { success: false, error: "Missing user." };
  const selfError = moderationWarningSelfError(actor.sub, sub);
  if (selfError) return { success: false, error: selfError };

  const rawReason = formData.get("warningReason");
  if (typeof rawReason !== "string") {
    return { success: false, error: INVALID_MODERATION_REASON_MESSAGE };
  }
  const reason = parseModerationReasonInput(rawReason);
  if (reason === null) {
    return { success: false, error: INVALID_MODERATION_REASON_MESSAGE };
  }

  try {
    await createModerationWarningClient(sub, { reason, actorAuthSub: actor.sub });
  } catch (error) {
    return actionFailure("messaging moderation warning", error, "admin");
  }
  revalidateMessageModeration();
  return { success: true };
}

export async function banUserFromMessagingAction(
  _prevState: MessageModerationActionState | null,
  formData: FormData,
): Promise<MessageModerationActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return MODERATION_UNAUTHORIZED;

  const sub = moderationTargetSub(formData);
  if (!sub) return { success: false, error: "Missing user." };
  const selfError = moderationBanSelfError(actor.sub, sub);
  if (selfError) return { success: false, error: selfError };

  const rawDuration = formData.get("messagingBanDurationSeconds");
  const durationSeconds =
    typeof rawDuration === "string"
      ? parseModerationBanDurationInput(rawDuration)
      : null;
  if (durationSeconds === null) {
    return { success: false, error: INVALID_BAN_DURATION_MESSAGE };
  }

  const rawReasonValue = formData.get("messagingBanReason");
  let reason: string | undefined;
  if (typeof rawReasonValue === "string" && rawReasonValue.trim() !== "") {
    const parsed = parseModerationReasonInput(rawReasonValue);
    if (parsed === null) {
      return { success: false, error: INVALID_MODERATION_REASON_MESSAGE };
    }
    reason = parsed;
  }

  try {
    await banUserFromMessagingClient(sub, {
      durationSeconds,
      ...(reason === undefined ? {} : { reason }),
      actorAuthSub: actor.sub,
    });
  } catch (error) {
    return actionFailure("messaging moderation ban", error, "admin");
  }
  revalidateMessageModeration();
  return { success: true };
}

export async function unbanUserFromMessagingAction(
  _prevState: MessageModerationActionState | null,
  formData: FormData,
): Promise<MessageModerationActionState> {
  const actor = await getCurrentUser();
  if (actor?.role !== "admin") return MODERATION_UNAUTHORIZED;

  const sub = moderationTargetSub(formData);
  if (!sub) return { success: false, error: "Missing user." };

  try {
    await unbanUserFromMessagingClient(sub, { actorAuthSub: actor.sub });
  } catch (error) {
    return actionFailure("messaging moderation unban", error, "admin");
  }
  revalidateMessageModeration();
  return { success: true };
}
