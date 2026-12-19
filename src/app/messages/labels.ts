import { getUser, type IdentityUser } from "@/lib/auth-client";
import { getUserRoles } from "@/lib/db";
import { logMessageFailure, normalizeAuthError } from "@/lib/message-client";
import { isMessageEligibleUser } from "@/lib/message-recipients";

export const LABEL_DEADLINE_MS = 3_000;
export const LABEL_CONCURRENCY = 8;

export interface ResolvedUserLabel {
  label: string;
  admin: boolean;
  canReply: boolean;
  username?: string;
}

export type UserLabelMap = Map<string, ResolvedUserLabel>;

export interface LabelViewer {
  sub: string;
  username: string;
}

function noReply(label: string): ResolvedUserLabel {
  return { label, admin: false, canReply: false };
}

/**
 * Resolve current display names for the unique user subs on a message page.
 * One shared 3 s deadline bounds all auth lookups; lookups run with concurrency
 * 8 and queued work is skipped once the deadline passes. Auth failures degrade
 * labels without failing the page. Admin badges come from one local role query
 * and are attached only to resolved live identities with a display name.
 */
export async function resolveUserLabels(
  subs: Iterable<string>,
  viewer: LabelViewer,
  deadline: number = Date.now() + LABEL_DEADLINE_MS,
): Promise<UserLabelMap> {
  const unique = [
    ...new Set(
      Array.from(subs).filter((sub): sub is string => typeof sub === "string" && sub.length > 0),
    ),
  ];
  const labels: UserLabelMap = new Map();

  for (const sub of unique) {
    if (sub === viewer.sub) {
      labels.set(sub, {
        label: "You",
        admin: false,
        canReply: true,
        username: viewer.username,
      });
    }
  }

  const others = unique.filter((sub) => sub !== viewer.sub);
  const results = new Map<string, IdentityUser | "missing" | "failed">();
  let firstFailure: unknown = null;
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (Date.now() >= deadline) return;
      const index = nextIndex;
      nextIndex += 1;
      const sub = others[index];
      if (sub === undefined) return;
      const remaining = deadline - Date.now();
      if (remaining < 1) return;
      try {
        const user = await getUser(sub, { timeoutMs: Math.max(1, remaining) });
        results.set(sub, user);
      } catch (error) {
        const normalized = normalizeAuthError(error, "lookup");
        if (normalized.status === 404) {
          results.set(sub, "missing");
        } else {
          results.set(sub, "failed");
          if (firstFailure === null) firstFailure = normalized;
        }
      }
    }
  }

  const workers = Math.min(LABEL_CONCURRENCY, others.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (firstFailure !== null) {
    logMessageFailure("message label lookup", firstFailure);
  }

  const liveNamedSubs: string[] = [];
  for (const sub of others) {
    const result = results.get(sub);
    if (result === undefined) {
      labels.set(sub, noReply("App user"));
      continue;
    }
    if (result === "missing") {
      labels.set(sub, noReply("Former user"));
      continue;
    }
    if (result === "failed") {
      labels.set(sub, noReply("App user"));
      continue;
    }
    if (result.deletedAt !== null) {
      labels.set(sub, noReply("Former user"));
      continue;
    }
    const displayName = result.name.trim();
    const canReply = isMessageEligibleUser(result);
    if (displayName === "") {
      labels.set(sub, {
        label: "App user",
        admin: false,
        canReply,
        username: result.username,
      });
      continue;
    }
    labels.set(sub, {
      label: result.name,
      admin: false,
      canReply,
      username: result.username,
    });
    liveNamedSubs.push(sub);
  }

  if (liveNamedSubs.length > 0) {
    let roles: Record<string, string> = {};
    try {
      roles = getUserRoles(liveNamedSubs);
    } catch {
      console.warn("[server] message label roles failed");
      roles = {};
    }
    for (const sub of liveNamedSubs) {
      const current = labels.get(sub);
      if (!current) continue;
      labels.set(sub, { ...current, admin: roles[sub] === "admin" });
    }
  }

  return labels;
}
