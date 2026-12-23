/**
 * Client-only draft storage for the two-phase E2EE start flow. The
 * conversation (and its group id) exists before its group key does, so a
 * message composed on the "start conversation" form is parked in
 * sessionStorage per group and offered back once encryption setup finishes.
 */
export interface E2eeMessageDraft {
  subject: string;
  body: string;
  savedAt: number;
}

const DRAFT_PREFIX = "message.e2eeDraft:";
const DRAFT_EVENT = "message-e2ee-draft";

/** Drafts older than this are ignored instead of restored. */
export const E2EE_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function e2eeDraftKey(groupId: string): string {
  return `${DRAFT_PREFIX}${groupId}`;
}

/** Raw snapshot for `useSyncExternalStore`; stable while storage is unchanged. */
export function readE2eeDraftRaw(groupId: string): string | null {
  return storage()?.getItem(e2eeDraftKey(groupId)) ?? null;
}

export function parseE2eeDraft(raw: string | null): E2eeMessageDraft | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { subject, body, savedAt } = value as Record<string, unknown>;
    if (
      typeof subject !== "string" ||
      typeof body !== "string" ||
      typeof savedAt !== "number"
    ) {
      return null;
    }
    if (Date.now() - savedAt > E2EE_DRAFT_MAX_AGE_MS) return null;
    return { subject, body, savedAt };
  } catch {
    return null;
  }
}

export function readE2eeDraft(groupId: string): E2eeMessageDraft | null {
  return parseE2eeDraft(readE2eeDraftRaw(groupId));
}

export function saveE2eeDraft(
  groupId: string,
  draft: { subject: string; body: string },
): void {
  const store = storage();
  if (!store) return;
  store.setItem(e2eeDraftKey(groupId), JSON.stringify({ ...draft, savedAt: Date.now() }));
  window.dispatchEvent(new Event(DRAFT_EVENT));
}

export function clearE2eeDraft(groupId: string): void {
  const store = storage();
  if (!store) return;
  store.removeItem(e2eeDraftKey(groupId));
  window.dispatchEvent(new Event(DRAFT_EVENT));
}

/** Same-tab drafts do not fire `storage`, so writes dispatch a local event too. */
export function subscribeE2eeDraft(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onChange);
  window.addEventListener(DRAFT_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(DRAFT_EVENT, onChange);
  };
}
