import type { AppRole } from "./db";

/**
 * Invariants for admin actions on accounts, kept out of the server actions so
 * they stay pure and unit-testable. Each returns an error message or null.
 */
export function removalError(
  actorSub: string,
  targetSub: string,
  targetRole: AppRole,
  usableAdminCount: number,
  targetUsable: boolean,
): string | null {
  if (targetSub === actorSub) return "You cannot remove your own account.";
  if (targetRole !== "admin") return null;
  // Removing an admin who is already banned/inactive/deleted does not reduce
  // the recoverable-admin count. Only a usable target counts toward the
  // "last admin" invariant.
  const remaining = usableAdminCount - (targetUsable ? 1 : 0);
  if (remaining < 1) return "Cannot remove the last usable admin. Promote another user to admin first.";
  return null;
}

export function banError(actorSub: string, targetSub: string): string | null {
  if (targetSub === actorSub) return "You cannot ban your own account.";
  return null;
}
