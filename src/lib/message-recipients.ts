import { isUsableIdentity } from "./admin-roster";
import type { IdentityUser } from "./auth-client";

/** Auth-owned username grammar; the same pattern the auth service validates. */
const MESSAGE_USERNAME_PATTERN = /^[A-Za-z0-9._@+-]{3,254}$/;

/**
 * Trim and validate a recipient username against the auth grammar. Returns
 * the trimmed username or null. The service remains the final authority.
 */
export function normalizeMessageUsername(raw: string): string | null {
  const trimmed = raw.trim();
  return MESSAGE_USERNAME_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Full-username case-insensitive match (`COLLATE NOCASE` semantics). Never a
 * substring match.
 */
export function usernameMatches(user: { username: string }, normalized: string): boolean {
  return user.username.toLowerCase() === normalized.toLowerCase();
}

/**
 * A message recipient or reply target must be a live, active, unbanned auth
 * identity. `isUsableIdentity` owns the active/ban rules; message delivery adds
 * the explicit deleted guard as defense in depth.
 */
export function isMessageEligibleUser(
  user: IdentityUser,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  return user.deletedAt === null && isUsableIdentity(user, nowSeconds);
}
