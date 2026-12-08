import { getUser, type IdentityUser } from "./auth-client";
import { getAllUserRoles } from "./db";

/** A local admin row is usable only when the identity can still recover the app. */
export function isUsableIdentity(
  user: IdentityUser,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!user.isActive) return false;
  return user.bannedUntil === null || user.bannedUntil <= nowSeconds;
}

/**
 * Count admins that can actually recover this app: the local role row must
 * point at a live, active, unbanned auth identity.
 *
 * The auth service owns identities, so a local `user_roles` row can go stale
 * when an operator deletes, deactivates, or bans the account through the
 * management API. The last-admin guard must use this live count instead of
 * trusting local rows.
 *
 * Fail closed: an auth lookup that fails (404, transport error, malformed
 * payload) does not count as usable. If the service is unavailable the count
 * is lower, which only makes removals more conservative.
 */
export async function countUsableAdmins(
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const roles = getAllUserRoles();
  const adminSubs = Object.entries(roles)
    .filter(([, role]) => role === "admin")
    .map(([sub]) => sub);
  if (adminSubs.length === 0) return 0;

  const results = await Promise.allSettled(adminSubs.map((sub) => getUser(sub)));
  let usable = 0;
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    if (isUsableIdentity(result.value, nowSeconds)) usable += 1;
  }
  return usable;
}
