import {
  listGroups,
  listInbox,
  listOutbox,
  type Message,
} from "@/lib/message-client";
import { resolveUserLabels, type UserLabelMap } from "../labels";

export type MuteCategory = "direct" | "group" | "thread";

export interface MuteCandidateView {
  index: number;
  label: string;
  username?: string;
}

export interface LoadedMuteCandidate extends MuteCandidateView {
  authSub: string;
}

export interface MuteCandidates {
  direct: LoadedMuteCandidate[];
  group: LoadedMuteCandidate[];
  thread: LoadedMuteCandidate[];
}

function classifyMessage(
  message: Message,
  groupKinds: ReadonlyMap<string, string>,
): MuteCategory {
  if (message.threadId !== undefined) return "thread";
  if (message.groupId === undefined) return "direct";
  return groupKinds.get(message.groupId) === "direct" ? "direct" : "group";
}

function candidateLabel(
  labels: UserLabelMap,
  authSub: string,
): { label: string; username?: string } {
  const entry = labels.get(authSub);
  if (!entry) return { label: "App user" };
  return {
    label: entry.label,
    ...(entry.username === undefined ? {} : { username: entry.username }),
  };
}

/** Resolve visible user-sender mute candidates server-side without exposing authSubs. */
export async function loadMuteCandidates(
  token: string,
  viewer: { sub: string; username: string },
): Promise<MuteCandidates> {
  const groupKinds = new Map<string, string>();
  try {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const result = await listGroups(token, {
        scope: "member",
        limit: 20,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const group of result.groups) groupKinds.set(group.id, group.kind);
      if (result.nextCursor === undefined) break;
      cursor = result.nextCursor;
    }
  } catch {
    // Classification falls back to group for unknown group ids.
  }

  const subsByCategory: Record<MuteCategory, Set<string>> = {
    direct: new Set(),
    group: new Set(),
    thread: new Set(),
  };
  const addMessage = (message: Message) => {
    if (message.senderKind !== "user") return;
    const sub = message.senderAuthSub;
    if (!sub || sub === viewer.sub) return;
    subsByCategory[classifyMessage(message, groupKinds)].add(sub);
  };

  for (const state of ["active", "archived"] as const) {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      try {
        const result = await listInbox(token, {
          state,
          limit: 50,
          includeContent: false,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const item of result.items) addMessage(item.message);
        if (result.nextCursor === undefined) break;
        cursor = result.nextCursor;
      } catch {
        break;
      }
    }
  }
  {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      try {
        const result = await listOutbox(token, {
          limit: 50,
          includeContent: false,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const message of result.items) addMessage(message);
        if (result.nextCursor === undefined) break;
        cursor = result.nextCursor;
      } catch {
        break;
      }
    }
  }

  const allSubs: string[] = [];
  for (const category of ["direct", "group", "thread"] as const) {
    allSubs.push(...subsByCategory[category]);
  }
  const labels = await resolveUserLabels(allSubs, viewer);

  const buildCategory = (category: MuteCategory): LoadedMuteCandidate[] =>
    [...subsByCategory[category]]
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .map((authSub, index) => ({
        authSub,
        index,
        ...candidateLabel(labels, authSub),
      }));

  return {
    direct: buildCategory("direct"),
    group: buildCategory("group"),
    thread: buildCategory("thread"),
  };
}

export function publicMuteCandidates(
  candidates: LoadedMuteCandidate[],
): MuteCandidateView[] {
  return candidates.map((candidate) => ({
    index: candidate.index,
    label: candidate.label,
    ...(candidate.username === undefined ? {} : { username: candidate.username }),
  }));
}
