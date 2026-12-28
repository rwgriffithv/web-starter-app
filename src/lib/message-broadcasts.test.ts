import { beforeEach, describe, expect, it, vi } from "vitest";

const state = new Map<string, string>();
vi.mock("./site-config", () => ({
  getSiteConfig: vi.fn((key: string) => state.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    state.set(key, value);
  }),
  transactSiteConfig: vi.fn((key: string, fn: (raw: string | undefined) => unknown) => {
    const outcome = fn(state.get(key)) as { result: unknown; next?: string };
    if (outcome.next !== undefined) state.set(key, outcome.next);
    return outcome.result;
  }),
}));

import {
  MESSAGE_BROADCASTS_CONFIG_KEY,
  MESSAGE_BROADCAST_MAX_ACTIVE,
  MESSAGE_BROADCAST_MAX_RECORDS,
  MESSAGE_BROADCAST_MAX_WINDOW_PAGES,
  broadcastAudienceClientKey,
  broadcastIdempotencyKey,
  broadcastPageLimit,
  broadcastTerminalReason,
  findBroadcastRecord,
  isBroadcastId,
  isBroadcastRecordOwner,
  isTerminalBroadcastStatus,
  isTerminalNonSentBroadcastStatus,
  newBroadcastRecord,
  pruneBroadcastRecords,
  readBroadcastRecords,
  splitAudienceBatches,
  startOrResumeBroadcastRecord,
  truncateBroadcastError,
  updateBroadcastRecordOutcome,
  MessageBroadcastStorageError,
  type BroadcastRecordPatch,
  type BroadcastUpdateGuard,
  type MessageBroadcastRecord,
} from "./message-broadcasts";

function updateBroadcastRecord(
  broadcastId: string,
  patch: BroadcastRecordPatch,
  nowSeconds?: number,
  guard?: BroadcastUpdateGuard,
): MessageBroadcastRecord | null {
  const outcome = updateBroadcastRecordOutcome(broadcastId, patch, nowSeconds, guard);
  return outcome.ok ? outcome.record : null;
}

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const AUDIENCE_1 = "33333333-3333-4333-8333-333333333333";
const NOW = 1_800_000_000;

function newRecordInput(overrides: Record<string, unknown> = {}) {
  return {
    broadcastId: ID_1,
    excludeAuthSub: "sub-admin",
    subject: "Subject",
    body: "Body text",
    nowSeconds: NOW,
    ...overrides,
  };
}

function makeRecord(
  broadcastId: string,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  return {
    ...newBroadcastRecord(newRecordInput({ broadcastId })),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.clear();
});

describe("broadcast records", () => {
  it("creates deterministic scanning records and rejects invalid inputs", () => {
    const record = newBroadcastRecord(newRecordInput());
    expect(record).toEqual({
      broadcastId: ID_1,
      status: "scanning",
      revision: 1,
      subject: "Subject",
      body: "Body text",
      excludeAuthSub: "sub-admin",
      eligibleCount: 0,
      entryCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(() => newBroadcastRecord(newRecordInput({ broadcastId: "bad" }))).toThrow(
      "invalid broadcast id",
    );
    expect(() => newBroadcastRecord(newRecordInput({ excludeAuthSub: "bad sub" }))).toThrow(
      "invalid broadcast exclude auth sub",
    );
    expect(() => newBroadcastRecord(newRecordInput({ subject: "" }))).toThrow();
    expect(broadcastIdempotencyKey(ID_1)).toBe(`broadcast:${ID_1}`);
    expect(broadcastAudienceClientKey(ID_1)).toBe(`broadcast:${ID_1}`);
    expect(isBroadcastRecordOwner(record, "sub-admin")).toBe(true);
    expect(isBroadcastRecordOwner(record, "sub-other")).toBe(false);
    expect(isBroadcastId(ID_1)).toBe(true);
    expect(isBroadcastId("bad")).toBe(false);
  });

  it("starts, resumes identical payloads, and rejects conflicting or terminal records", () => {
    const created = startOrResumeBroadcastRecord(newRecordInput());
    expect(created.kind).toBe("created");
    const resumed = startOrResumeBroadcastRecord(newRecordInput({ nowSeconds: NOW + 5 }));
    expect(resumed).toMatchObject({ kind: "resumed", record: { revision: 1, updatedAt: NOW } });
    expect(startOrResumeBroadcastRecord(newRecordInput({ body: "Changed" })).kind).toBe(
      "content_mismatch",
    );
    expect(
      startOrResumeBroadcastRecord(newRecordInput({ excludeAuthSub: "sub-other" })).kind,
    ).toBe("owner_conflict");

    expect(updateBroadcastRecord(ID_1, { status: "sent" }, NOW + 1)?.status).toBe("sent");
    expect(startOrResumeBroadcastRecord(newRecordInput({ nowSeconds: NOW + 2 })).kind).toBe(
      "terminal",
    );
  });

  it("saves, finds, and updates records with CAS revisions and immutable identity fields", () => {
    const record = makeRecord(ID_1);
    expect(startOrResumeBroadcastRecord(newRecordInput())).toEqual({
      kind: "created",
      record,
    });
    expect(findBroadcastRecord(ID_1, readBroadcastRecords(NOW))).toEqual(record);
    expect(findBroadcastRecord("bad", readBroadcastRecords(NOW))).toBeNull();

    const withAudience = updateBroadcastRecord(ID_1, { audienceId: AUDIENCE_1 }, NOW + 1);
    expect(withAudience).toMatchObject({
      broadcastId: ID_1,
      audienceId: AUDIENCE_1,
      revision: 2,
      excludeAuthSub: "sub-admin",
      createdAt: NOW,
      updatedAt: NOW + 1,
    });
    expect(withAudience).not.toHaveProperty("authOffset");

    const updated = updateBroadcastRecord(
      ID_1,
      { status: "sent", audienceId: null, messageId: "message-1", eligibleCount: 3, entryCount: 2 },
      NOW + 5,
      { expectedOwner: "sub-admin", expectedRevision: 2, allowedStatuses: ["scanning"] },
    );
    expect(updated).toMatchObject({
      status: "sent",
      revision: 3,
      messageId: "message-1",
      eligibleCount: 3,
      entryCount: 2,
      updatedAt: NOW + 5,
    });
    expect(updated).not.toHaveProperty("audienceId");
    expect(updateBroadcastRecord(ID_1, { status: "stopped" }, NOW + 6)).toBeNull();
    expect(
      updateBroadcastRecordOutcome(
        ID_1,
        { lastError: "x" },
        NOW + 6,
        { allowedStatuses: ["scanning"] },
      ),
    ).toMatchObject({
      ok: false,
      reason: "status_mismatch",
    });
    expect(
      updateBroadcastRecordOutcome(
        ID_1,
        { lastError: "x" },
        NOW + 6,
        { expectedOwner: "sub-other" },
      ),
    ).toMatchObject({ ok: false, reason: "owner_mismatch" });
    expect(
      updateBroadcastRecordOutcome(
        ID_1,
        { lastError: "x" },
        NOW + 6,
        { expectedRevision: 2 },
      ),
    ).toMatchObject({ ok: false, reason: "revision_mismatch" });
    expect(updateBroadcastRecordOutcome(ID_2, { status: "stopped" }, NOW + 8)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(updateBroadcastRecord(ID_1, { status: "sent" }, NOW + 7)?.status).toBe("sent");
  });

  it("clears optional fields and keeps terminal non-sent records without messageId", () => {
    startOrResumeBroadcastRecord(newRecordInput({ broadcastId: ID_2 }));
    expect(
      updateBroadcastRecord(
        ID_2,
        { status: "stopped", audienceId: AUDIENCE_1 },
        NOW,
      ),
    ).toMatchObject({ status: "stopped", audienceId: AUDIENCE_1 });
    const cleared = updateBroadcastRecord(ID_2, { audienceId: null, lastError: null }, NOW + 1, {
      allowedStatuses: ["stopped"],
    });
    expect(cleared).not.toHaveProperty("audienceId");
    expect(cleared).not.toHaveProperty("lastError");
    startOrResumeBroadcastRecord(newRecordInput({ broadcastId: ID_1, nowSeconds: NOW + 2 }));
    expect(
      updateBroadcastRecord(
        ID_1,
        { status: "stopped", authCursor: "cursor-1" },
        NOW + 2,
      ),
    ).toMatchObject({ status: "stopped", authCursor: "cursor-1" });
    expect(updateBroadcastRecord(ID_1, { authCursor: null }, NOW + 3)).not.toHaveProperty(
      "authCursor",
    );
  });

  it("rejects corrupt, oversized, duplicate, and malformed stored lists", () => {
    expect(readBroadcastRecords(NOW)).toEqual([]);
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, "not-json");
    expect(() => readBroadcastRecords(NOW)).toThrow(MessageBroadcastStorageError);
    state.clear();
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify("x".repeat(16 * 1024 * 1024 + 1)));
    expect(() => readBroadcastRecords(NOW)).toThrow(MessageBroadcastStorageError);

    const valid = makeRecord(ID_1);
    const malformed = [
      { ...valid, broadcastId: "bad" },
      { ...valid, unexpected: true },
      { ...valid, groupId: "group-1" },
      { ...valid, status: "paused" },
      { ...valid, revision: 0 },
      { ...valid, excludeAuthSub: "" },
      { ...valid, excludeAuthSub: "x".repeat(129) },
      { ...valid, audienceId: "bad id" },
      { ...valid, authCursor: "bad cursor" },
      { ...valid, authOffset: 0 },
      { ...valid, eligibleCount: -1 },
      { ...valid, entryCount: 1.5 },
      { ...valid, messageId: "" },
      { ...valid, lastError: "x".repeat(513) },
      { ...valid, subject: "" },
      null,
      [],
    ];
    for (const bad of malformed) {
      state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify([bad]));
      expect(() => readBroadcastRecords(NOW)).toThrow(MessageBroadcastStorageError);
    }
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify([valid, { ...valid }]));
    expect(() => readBroadcastRecords(NOW)).toThrow(MessageBroadcastStorageError);
    expect(() => startOrResumeBroadcastRecord(newRecordInput({ nowSeconds: NOW }))).toThrow(
      MessageBroadcastStorageError,
    );
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify([valid]));
    expect(readBroadcastRecords(NOW)).toEqual([valid]);
  });

  it("prunes only old terminal records and preserves active work across caps", () => {
    const cutoff = NOW - 90 * 86_400;
    const activeExpired = makeRecord(ID_1, {
      createdAt: cutoff - 10,
      updatedAt: cutoff - 10,
    });
    const oldTerminal = makeRecord(ID_2, {
      status: "sent",
      createdAt: cutoff - 1,
      updatedAt: cutoff - 1,
    });
    expect(pruneBroadcastRecords([activeExpired, oldTerminal], NOW)).toEqual([activeExpired]);

    const manyActive = Array.from({ length: MESSAGE_BROADCAST_MAX_RECORDS + 1 }, (_, index) =>
      makeRecord(`10000000-0000-4000-8000-${String(index).padStart(12, "0")}`, {
        createdAt: NOW + index,
        updatedAt: NOW + index,
      }),
    );
    expect(() => pruneBroadcastRecords(manyActive, NOW + 100)).toThrow(
      MessageBroadcastStorageError,
    );

    const terminals = Array.from({ length: MESSAGE_BROADCAST_MAX_RECORDS + 1 }, (_, index) =>
      makeRecord(`10000000-0000-4000-8000-${String(index).padStart(12, "0")}`, {
        status: "sent",
        createdAt: NOW + index,
        updatedAt: NOW + index,
      }),
    );
    const pruned = pruneBroadcastRecords(terminals, NOW + 100);
    expect(pruned).toHaveLength(MESSAGE_BROADCAST_MAX_RECORDS);
    expect(pruned[0]?.createdAt).toBe(NOW + 50);

    const tied = pruneBroadcastRecords(
      [
        makeRecord(ID_1, { status: "sent", createdAt: NOW, updatedAt: NOW }),
        makeRecord(ID_2, { status: "sent", createdAt: NOW, updatedAt: NOW }),
      ],
      NOW,
    );
    expect(tied.map((item) => item.broadcastId)).toEqual([ID_2, ID_1]);

    const active = Array.from({ length: MESSAGE_BROADCAST_MAX_ACTIVE - 1 }, (_, index) => ({
      broadcastId: `10000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
      nowSeconds: NOW + index,
    }));
    for (const record of active) {
      expect(startOrResumeBroadcastRecord(newRecordInput(record)).kind).toBe("created");
    }
    expect(startOrResumeBroadcastRecord(newRecordInput({ nowSeconds: NOW })).kind).toBe("created");
    expect(
      startOrResumeBroadcastRecord(newRecordInput({ body: "Changed", nowSeconds: NOW })).kind,
    ).toBe("content_mismatch");
    expect(() =>
      startOrResumeBroadcastRecord(
        newRecordInput({ broadcastId: ID_2, nowSeconds: NOW }),
      ),
    ).toThrow(MessageBroadcastStorageError);
  });
});

describe("broadcast window helpers", () => {
  it("identifies terminal states and reasons", () => {
    for (const status of ["sent", "no_recipients", "stopped", "abandoned"] as const) {
      expect(isTerminalBroadcastStatus(status)).toBe(true);
      expect(broadcastTerminalReason(makeRecord(ID_1, { status }))).toEqual(expect.any(String));
    }
    for (const status of ["stopped", "no_recipients", "abandoned"] as const) {
      expect(isTerminalNonSentBroadcastStatus(status)).toBe(true);
    }
    expect(isTerminalNonSentBroadcastStatus("sent")).toBe(false);
    expect(isTerminalBroadcastStatus("scanning")).toBe(false);
    expect(broadcastTerminalReason(makeRecord(ID_1))).toBeNull();
    expect(
      broadcastTerminalReason(makeRecord(ID_1, { status: "stopped", lastError: "audience failed" })),
    ).toContain("audience failed");
  });

  it("bounds pages, idempotent batches, and errors", () => {
    expect(broadcastPageLimit(1_000)).toBe(200);
    expect(broadcastPageLimit(50)).toBe(50);
    expect(broadcastPageLimit(0)).toBe(1);
    expect(MESSAGE_BROADCAST_MAX_WINDOW_PAGES).toBe(10);
    const subs = Array.from({ length: 7 }, (_, index) => `sub-${index}`);
    expect(splitAudienceBatches(subs, 3)).toEqual([
      ["sub-0", "sub-1", "sub-2"],
      ["sub-3", "sub-4", "sub-5"],
      ["sub-6"],
    ]);
    expect(splitAudienceBatches([], 3)).toEqual([]);
    expect(truncateBroadcastError("x".repeat(600))).toHaveLength(512);
    expect(truncateBroadcastError("short")).toBe("short");
  });
});
