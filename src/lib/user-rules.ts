import type { AppRole } from "./db";

/**
 * Invariants for admin actions on accounts, kept out of the server actions so
 * they stay pure and unit-testable. Each returns an error message or null.
 */
export function removalError(
  actorSub: string,
  targetSub: string,
  targetRole: AppRole,
  adminCount: number,
): string | null {
  if (targetSub === actorSub) return "You cannot remove your own account.";
  if (targetRole === "admin" && adminCount <= 1) return "Cannot remove the last admin.";
  return null;
}

export function banError(actorSub: string, targetSub: string): string | null {
  if (targetSub === actorSub) return "You cannot ban your own account.";
  return null;
}
