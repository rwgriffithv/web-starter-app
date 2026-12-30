import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/store";
import { fetchMessagesLayout } from "./api";
import { useMessagesLayoutStore } from "./store";
import type { MessagesLayoutData, ModerationStatus } from "./types";

vi.mock("./api", () => ({
  fetchMessagesLayout: vi.fn<() => Promise<MessagesLayoutData>>(),
}));

const fetchLayoutMock = vi.mocked(fetchMessagesLayout);

function signIn(): void {
  const auth = useAuthStore();
  auth.user = {
    sub: "viewer-sub",
    username: "viewer",
    name: "Viewer",
    bannedUntil: null,
    banReason: null,
    role: "guest",
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const moderationStatus: ModerationStatus = {
  activeBan: null,
  warnings: [{ id: "warning-1", reason: "Review conduct", createdAt: 1_700_000_000 }],
};

beforeEach(() => {
  setActivePinia(createPinia());
  fetchLayoutMock.mockReset();
});

describe("messages layout store", () => {
  it("loads layout state for a signed-in viewer", async () => {
    signIn();
    const store = useMessagesLayoutStore();
    fetchLayoutMock.mockResolvedValue({
      configured: true,
      moderationStatus,
    });

    await store.load();

    expect(store.configured).toBe(true);
    expect(store.loaded).toBe(true);
    expect(store.ready).toBe(true);
    expect(store.moderationStatus).toEqual(moderationStatus);
    expect(store.layoutError).toBeNull();
  });

  it("marks signed-out viewers loaded without fetching protected data", async () => {
    const store = useMessagesLayoutStore();

    await store.load();

    expect(fetchLayoutMock).not.toHaveBeenCalled();
    expect(store.configured).toBe(true);
    expect(store.loaded).toBe(true);
    expect(store.ready).toBe(false);
    expect(store.moderationStatus).toBeNull();
  });

  it("maps unconfigured and generic errors without retaining moderation state", async () => {
    signIn();
    const store = useMessagesLayoutStore();
    fetchLayoutMock.mockResolvedValueOnce({
      configured: true,
      moderationStatus,
    });
    await store.load();

    fetchLayoutMock.mockRejectedValueOnce(
      Object.assign(new Error("not_configured"), { code: "not_configured" }),
    );
    await store.load();

    expect(store.configured).toBe(false);
    expect(store.loaded).toBe(true);
    expect(store.ready).toBe(false);
    expect(store.moderationStatus).toBeNull();

    fetchLayoutMock.mockRejectedValueOnce(
      Object.assign(new Error("unavailable"), { code: "unavailable" }),
    );
    await store.load();

    expect(store.configured).toBe(true);
    expect(store.loaded).toBe(true);
    expect(store.ready).toBe(true);
  });

  it("ignores an older response after a newer load starts", async () => {
    signIn();
    const store = useMessagesLayoutStore();
    const first = deferred<MessagesLayoutData>();
    let firstSignal: AbortSignal | undefined;
    fetchLayoutMock
      .mockImplementationOnce((signal) => {
        firstSignal = signal;
        return first.promise;
      })
      .mockResolvedValueOnce({
        configured: false,
        moderationStatus: null,
      });

    const firstLoad = store.load();
    const secondLoad = store.load();
    await secondLoad;
    first.resolve({
      configured: true,
      moderationStatus,
    });
    await firstLoad;

    expect(firstSignal?.aborted).toBe(true);
    expect(store.configured).toBe(false);
    expect(store.moderationStatus).toBeNull();
  });

  it("aborts pending work and clears state on reset", async () => {
    signIn();
    const store = useMessagesLayoutStore();
    const pending = deferred<MessagesLayoutData>();
    let signal: AbortSignal | undefined;
    fetchLayoutMock.mockImplementationOnce((requestSignal) => {
      signal = requestSignal;
      return pending.promise;
    });

    const loading = store.load();
    expect(store.loaded).toBe(false);
    store.reset();
    pending.resolve({
      configured: false,
      moderationStatus,
    });
    await loading;

    expect(signal?.aborted).toBe(true);
    expect(store.configured).toBe(true);
    expect(store.loaded).toBe(false);
    expect(store.ready).toBe(false);
    expect(store.moderationStatus).toBeNull();
  });
});
