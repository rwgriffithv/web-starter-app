import { isUsableIdentity } from "./admin-roster";
import { getCryptoReadiness } from "./message-crypto-store";
import {
  findDeletedUserByUsername,
  findUserByUsername,
  type IdentityUser,
} from "./auth-client";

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

export const RECIPIENT_RESOLUTION_DEADLINE_MS = 3_000;
export const RECIPIENT_RESOLUTION_CONCURRENCY = 8;

export interface ResolvedMessageRecipient {
  authSub: string;
  username: string;
  displayName: string;
}

export interface ResolveRecipientsOptions {
  deadlineMs?: number;
  concurrency?: number;
  /** Matching the signed-in viewer's own sub bypasses eligibility (self sends). */
  allowSelfSub?: string;
  /** Removal/role actions may target accounts that are no longer eligible. */
  requireEligible?: boolean;
  lookup?: typeof findUserByUsername;
  /** Exact tombstone lookup used only when `requireEligible` is false. */
  lookupDeleted?: typeof findDeletedUserByUsername;
}

export interface ResolvedRecipientsResult {
  resolved: ResolvedMessageRecipient[];
  rejected: string[];
}

/**
 * Resolve a bounded list of usernames server-side exactly (case-insensitive
 * full match), deduplicating, filtering ineligible accounts, and sharing one
 * deadline across bounded concurrent auth lookups. Raw auth subs never leave
 * the server; callers pass resulting subs only to the message service.
 */
export async function resolveMessageRecipientUsernames(
  rawUsernames: string[],
  options: ResolveRecipientsOptions = {},
): Promise<ResolvedRecipientsResult> {
  const deadlineMs = options.deadlineMs ?? RECIPIENT_RESOLUTION_DEADLINE_MS;
  const deadline = Date.now() + deadlineMs;
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? RECIPIENT_RESOLUTION_CONCURRENCY, 16),
  );
  const lookup = options.lookup ?? findUserByUsername;
  const lookupDeleted = options.lookupDeleted ?? findDeletedUserByUsername;
  const rejected: string[] = [];
  const normalizedOrder: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawUsernames) {
    const normalized = normalizeMessageUsername(raw);
    if (normalized === null) {
      rejected.push(raw);
      continue;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      rejected.push(raw);
      continue;
    }
    seen.add(key);
    normalizedOrder.push(normalized);
  }

  const results = new Map<string, ResolvedMessageRecipient | null>();
  let nextIndex = 0;
  async function worker(): Promise<void> {
    for (;;) {
      if (Date.now() >= deadline) return;
      const index = nextIndex;
      nextIndex += 1;
      const username = normalizedOrder[index];
      if (username === undefined) return;
      const remaining = deadline - Date.now();
      if (remaining < 1) return;
      try {
        const lookupOptions = { timeoutMs: Math.max(1, remaining) };
        let user = await lookup(username, lookupOptions);
        const requireEligible = options.requireEligible ?? true;
        if (user === null && !requireEligible) {
          const remainingForDeleted = deadline - Date.now();
          if (remainingForDeleted < 1) return;
          user = await lookupDeleted(username, {
            timeoutMs: Math.max(1, remainingForDeleted),
          });
        }
        if (
          user === null ||
          user.username.trim() === "" ||
          !usernameMatches(user, username)
        ) {
          results.set(username, null);
          continue;
        }
        const allowedSelf = options.allowSelfSub !== undefined && user.sub === options.allowSelfSub;
        if (!allowedSelf && requireEligible && !isMessageEligibleUser(user)) {
          results.set(username, null);
          continue;
        }
        results.set(username, {
          authSub: user.sub,
          username: user.username,
          displayName: user.name.trim() || "App user",
        });
      } catch {
        results.set(username, null);
      }
    }
  }
  const workers = Math.min(concurrency, normalizedOrder.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  const resolved: ResolvedMessageRecipient[] = [];
  const seenSubs = new Set<string>();
  for (const username of normalizedOrder) {
    const result = results.get(username);
    if (!result) {
      rejected.push(username);
      continue;
    }
    if (seenSubs.has(result.authSub)) {
      rejected.push(username);
      continue;
    }
    seenSubs.add(result.authSub);
    resolved.push(result);
  }
  return { resolved, rejected };
}

export interface ReadyE2eeRecipient {
  authSub: string;
  identityFingerprint: string;
  publicIdentityJson: string;
}

export interface E2eeRecipientReadiness {
  ready: boolean;
  readyRecipients: ReadyE2eeRecipient[];
  /** Internal-only missing auth subjects; never render or log raw subs. */
  missingAuthSubs: string[];
}

/**
 * Server-only E2EE recipient preflight. Every participant (including the
 * creator) must have a registered identity and complete backup before an E2EE
 * group can be created or wraps generated. Callers expose only counts/copy.
 */
export function getE2eeRecipientReadiness(
  authSubs: readonly string[],
): E2eeRecipientReadiness {
  const unique = [...new Set(authSubs)];
  const readyRecipients: ReadyE2eeRecipient[] = [];
  const missingAuthSubs: string[] = [];
  for (const authSub of unique) {
    const readiness = getCryptoReadiness(authSub);
    if (readiness.identity === null || !readiness.ready) {
      missingAuthSubs.push(authSub);
      continue;
    }
    readyRecipients.push({
      authSub,
      identityFingerprint: readiness.identity.fingerprint,
      publicIdentityJson: readiness.identity.publicIdentityJson,
    });
  }
  return {
    ready: unique.length > 0 && missingAuthSubs.length === 0,
    readyRecipients,
    missingAuthSubs,
  };
}

/**
 * Sender-initiated explicit audience selection must never include the sender
 * auth subject in recipient notification eligibility. Group fanout already
 * excludes the sender; this mirrors the rule for explicit audience lists.
 */
export function excludeSelfFromNotificationRecipients(
  recipients: readonly string[],
  senderAuthSub: string | null | undefined,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const recipient of recipients) {
    if (senderAuthSub !== null && senderAuthSub !== undefined && recipient === senderAuthSub) {
      continue;
    }
    if (seen.has(recipient)) continue;
    seen.add(recipient);
    out.push(recipient);
  }
  return out;
}
