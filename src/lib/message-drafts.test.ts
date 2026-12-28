import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  E2EE_DRAFT_MAX_AGE_MS,
  clearE2eeDraft,
  e2eeDraftKey,
  parseE2eeDraft,
  readE2eeDraftRaw,
  saveE2eeDraft,
  subscribeE2eeDraft,
} from "./message-drafts";

const GROUP = "group-1";

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useRealTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("E2EE message drafts", () => {
  it("round-trips a draft through per-group session storage", () => {
    saveE2eeDraft(GROUP, { subject: "Subject", body: "Body" });
    expect(window.sessionStorage.getItem(e2eeDraftKey(GROUP))).toBeTruthy();
    expect(parseE2eeDraft(readE2eeDraftRaw(GROUP))).toMatchObject({
      subject: "Subject",
      body: "Body",
    });
    expect(parseE2eeDraft(readE2eeDraftRaw("other-group"))).toBeNull();
  });

  it("rejects malformed and expired drafts", () => {
    expect(parseE2eeDraft(null)).toBeNull();
    expect(parseE2eeDraft("{not json")).toBeNull();
    expect(parseE2eeDraft(JSON.stringify({ subject: "S" }))).toBeNull();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
    const stale = {
      subject: "S",
      body: "B",
      savedAt: Date.now() - E2EE_DRAFT_MAX_AGE_MS - 1,
    };
    window.sessionStorage.setItem(e2eeDraftKey(GROUP), JSON.stringify(stale));
    expect(parseE2eeDraft(readE2eeDraftRaw(GROUP))).toBeNull();
  });

  it("clears a draft and notifies same-tab subscribers on write and clear", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeE2eeDraft(listener);
    saveE2eeDraft(GROUP, { subject: "S", body: "B" });
    clearE2eeDraft(GROUP);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(window.sessionStorage.getItem(e2eeDraftKey(GROUP))).toBeNull();
    unsubscribe();
    saveE2eeDraft(GROUP, { subject: "S", body: "B" });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
