import { beforeEach, describe, expect, it, vi } from "vitest";

const state = new Map<string, string>();
vi.mock("./site-config", () => ({
  getSiteConfig: vi.fn((key: string) => state.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    state.set(key, value);
  }),
}));

import { setSiteConfig } from "./site-config";
import {
  MESSAGE_BROADCAST_MAX_RECORDS,
  MESSAGE_BROADCAST_MAX_WINDOW_PAGES,
  MESSAGE_BROADCAST_RETENTION_DAYS,
  MESSAGE_BROADCASTS_CONFIG_KEY,
  broadcastAudienceClientKey,
  broadcastIdempotencyKey,
  broadcastPageLimit,
  broadcastTerminalReason,
  findBroadcastRecord,
  isBroadcastId,
  isBroadcastRecordOwner,
  isShortAuthPage,
  isTerminalBroadcastStatus,
  isTerminalNonSentBroadcastStatus,
  newBroadcastId,
  newBroadcastRecord,
  pruneBroadcastRecords,
  readBroadcastRecords,
  saveBroadcastRecord,
  splitAudienceBatches,
  truncateBroadcastError,
  updateBroadcastRecord,
  type MessageBroadcastRecord,
} from "./message-broadcasts";

const mockSet = vi.mocked(setSiteConfig);

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const AUDIENCE_1 = "33333333-3333-4333-8333-333333333333";
const NOW = 1_800_000_000;

function makeRecord(
  broadcastId: string,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  return {
    ...newBroadcastRecord(broadcastId, "sub-admin", NOW),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.clear();
});

describe("broadcast records", () => {
  it("creates deterministic scanning records and rejects invalid broadcast ids", () => {
    const record = newBroadcastRecord(ID_1, "sub-admin", NOW);
    expect(record).toEqual({
      broadcastId: ID_1,
      status: "scanning",
      excludeAuthSub: "sub-admin",
      authOffset: 0,
      eligibleCount: 0,
      entryCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(record).not.toHaveProperty("label");
    expect(record).not.toHaveProperty("groupId");
    expect(() => newBroadcastRecord("bad", "sub-admin", NOW)).toThrow("invalid broadcast id");
    expect(() => newBroadcastRecord(ID_1, "bad sub", NOW)).toThrow(
      "invalid broadcast exclude auth sub",
    );
    expect(broadcastIdempotencyKey(ID_1)).toBe(`broadcast:${ID_1}`);
    expect(broadcastAudienceClientKey(ID_1)).toBe(`broadcast:${ID_1}`);
    expect(isBroadcastRecordOwner(record, "sub-admin")).toBe(true);
    expect(isBroadcastRecordOwner(record, "sub-other")).toBe(false);
    expect(isBroadcastId(ID_1)).toBe(true);
    expect(isBroadcastId("bad")).toBe(false);
    expect(newBroadcastId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("saves, finds, and updates records while preserving immutable identity fields", () => {
    const record = makeRecord(ID_1);
    saveBroadcastRecord(record, NOW);
    expect(mockSet).toHaveBeenCalledWith(
      MESSAGE_BROADCASTS_CONFIG_KEY,
      JSON.stringify([record]),
    );
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify([record]));

    expect(findBroadcastRecord(ID_1, readBroadcastRecords(NOW))).toEqual(record);
    expect(findBroadcastRecord("bad", readBroadcastRecords(NOW))).toBeNull();
    expect(readBroadcastRecords(NOW)).toEqual([record]);

    const withAudience = updateBroadcastRecord(
      ID_1,
      { audienceId: AUDIENCE_1 },
      NOW + 1,
    );
    expect(withAudience).toMatchObject({
      broadcastId: ID_1,
      audienceId: AUDIENCE_1,
      excludeAuthSub: "sub-admin",
      createdAt: NOW,
      updatedAt: NOW + 1,
    });
    expect(withAudience).not.toHaveProperty("groupId");
    expect(withAudience).not.toHaveProperty("label");

    const updated = updateBroadcastRecord(
      ID_1,
      { status: "sent", audienceId: null, messageId: "message-1", eligibleCount: 3, entryCount: 2 },
      NOW + 5,
    );
    expect(updated).toMatchObject({
      broadcastId: ID_1,
      status: "sent",
      messageId: "message-1",
      eligibleCount: 3,
      entryCount: 2,
      createdAt: NOW,
      updatedAt: NOW + 5,
    });
    expect(updated).not.toHaveProperty("audienceId");
    expect(readBroadcastRecords(NOW + 5)).toEqual([updated]);

    const cleared = updateBroadcastRecord(ID_1, { lastError: null }, NOW + 6);
    expect(cleared).toEqual({ ...updated, updatedAt: NOW + 6 });

    // A guarded update cannot overwrite a record that already left the
    // expected state (for example a stale admin tab after a send).
    expect(
      updateBroadcastRecord(ID_1, { status: "stopped" }, NOW + 7, {
        allowedStatuses: ["scanning"],
      }),
    ).toBeNull();
    expect(readBroadcastRecords(NOW + 7)[0]?.status).toBe("sent");

    expect(updateBroadcastRecord(ID_2, { status: "stopped" }, NOW + 8)).toBeNull();
    expect(() => saveBroadcastRecord({ ...record, broadcastId: "bad" }, NOW)).toThrow(
      "invalid broadcast record",
    );
    expect(() =>
      updateBroadcastRecord(ID_1, { status: "nope" as MessageBroadcastRecord["status"] }, NOW),
    ).toThrow("invalid broadcast record update");
  });

  it("keeps audienceId until cleanup clears it and allows terminal records without messageId", () => {
    const record = makeRecord(ID_2, {
      status: "no_recipients",
      audienceId: AUDIENCE_1,
      entryCount: 0,
    });
    saveBroadcastRecord(record, NOW);
    expect(readBroadcastRecords(NOW)).toEqual([record]);

    const retained = updateBroadcastRecord(ID_2, { lastError: "retry cleanup" }, NOW + 1, {
      allowedStatuses: ["no_recipients"],
    });
    expect(retained?.audienceId).toBe(AUDIENCE_1);
    expect(retained).not.toHaveProperty("messageId");

    const cleared = updateBroadcastRecord(
      ID_2,
      { audienceId: null },
      NOW + 2,
      { allowedStatuses: ["no_recipients"] },
    );
    expect(cleared).not.toHaveProperty("audienceId");
  });

  it("rejects corrupt, oversized, duplicate, and malformed stored lists", () => {
    expect(readBroadcastRecords(NOW)).toEqual([]);
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, "not-json");
    expect(readBroadcastRecords(NOW)).toEqual([]);
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify({ records: [] }));
    expect(readBroadcastRecords(NOW)).toEqual([]);
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify("x".repeat(256 * 1024 + 1)));
    expect(readBroadcastRecords(NOW)).toEqual([]);

    const tooMany = Array.from({ length: MESSAGE_BROADCAST_MAX_RECORDS * 2 + 1 }, (_, index) =>
      makeRecord(`10000000-0000-4000-8000-${String(index).padStart(12, "0")}`, {
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify(tooMany));
    expect(readBroadcastRecords(NOW)).toEqual([]);

    const valid = makeRecord(ID_1);
    const malformed = [
      { ...valid, broadcastId: "bad" },
      { ...valid, label: "bc-legacy" },
      { ...valid, groupId: "group-1" },
      { ...valid, status: "paused" },
      { ...valid, excludeAuthSub: "" },
      { ...valid, excludeAuthSub: "x".repeat(129) },
      { ...valid, audienceId: "bad id" },
      { ...valid, authOffset: -1 },
      { ...valid, authOffset: 1.5 },
      { ...valid, eligibleCount: -1 },
      { ...valid, entryCount: -1 },
      { ...valid, entryCount: 1.5 },
      { ...valid, authTotal: -1 },
      { ...valid, createdAt: -1 },
      { ...valid, updatedAt: 1.5 },
      { ...valid, messageId: "" },
      { ...valid, messageId: "x".repeat(129) },
      { ...valid, lastError: 7 },
      { ...valid, lastError: "x".repeat(513) },
      null,
      [],
    ];
    state.set(
      MESSAGE_BROADCASTS_CONFIG_KEY,
      JSON.stringify([...malformed, valid, { ...valid }]),
    );
    expect(readBroadcastRecords(NOW)).toEqual([valid]);
  });

  it("prunes records outside the 90-day window and bounds the newest 50", () => {
    const cutoff = NOW - MESSAGE_BROADCAST_RETENTION_DAYS * 86_400;
    const expired = makeRecord(ID_1, {
      createdAt: cutoff - 1,
      updatedAt: cutoff - 1,
    });
    const retained = makeRecord(ID_2, {
      createdAt: cutoff,
      updatedAt: cutoff,
    });
    expect(pruneBroadcastRecords([expired, retained], NOW)).toEqual([retained]);

    const many = Array.from({ length: 60 }, (_, index) =>
      makeRecord(`10000000-0000-4000-8000-${String(index).padStart(12, "0")}`, {
        createdAt: NOW + index,
        updatedAt: NOW + index,
      }),
    );
    const pruned = pruneBroadcastRecords(many, NOW + 100);
    expect(pruned).toHaveLength(MESSAGE_BROADCAST_MAX_RECORDS);
    expect(pruned[0]?.createdAt).toBe(NOW + 59);
    expect(pruned[49]?.createdAt).toBe(NOW + 10);

    const tied = pruneBroadcastRecords(
      [
        makeRecord(ID_1, { createdAt: NOW, updatedAt: NOW }),
        makeRecord(ID_2, { createdAt: NOW, updatedAt: NOW }),
      ],
      NOW,
    );
    expect(tied.map((item) => item.broadcastId)).toEqual([ID_2, ID_1]);
  });

  it("reads a record after its retention window drops it from the stored list", () => {
    const record = makeRecord(ID_1, { createdAt: NOW, updatedAt: NOW });
    state.set(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify([record]));
    const muchLater = NOW + (MESSAGE_BROADCAST_RETENTION_DAYS + 1) * 86_400;
    expect(readBroadcastRecords(muchLater)).toEqual([]);
    saveBroadcastRecord(makeRecord(ID_2, { createdAt: muchLater, updatedAt: muchLater }), muchLater);
    expect(JSON.parse(state.get(MESSAGE_BROADCASTS_CONFIG_KEY) ?? "[]")).toHaveLength(1);
  });
});

describe("broadcast state and window helpers", () => {
  it("identifies terminal states and renders non-terminal state without a reason", () => {
    for (const status of ["sent", "no_recipients", "stopped", "abandoned"] as const) {
      expect(isTerminalBroadcastStatus(status)).toBe(true);
      expect(broadcastTerminalReason(makeRecord(ID_1, { status }))).toEqual(expect.any(String));
    }
    for (const status of ["stopped", "no_recipients", "abandoned"] as const) {
      expect(isTerminalNonSentBroadcastStatus(status)).toBe(true);
    }
    expect(isTerminalNonSentBroadcastStatus("sent")).toBe(false);
    expect(isTerminalNonSentBroadcastStatus("scanning")).toBe(false);
    expect(isTerminalBroadcastStatus("scanning")).toBe(false);
    expect(broadcastTerminalReason(makeRecord(ID_1))).toBeNull();
    expect(
      broadcastTerminalReason(
        makeRecord(ID_1, { status: "stopped", lastError: "audience failed" }),
      ),
    ).toContain("audience failed");
  });

  it("bounds auth page sizes, short-page completion, idempotent batches, and errors", () => {
    expect(broadcastPageLimit(1_000)).toBe(200);
    expect(broadcastPageLimit(50)).toBe(50);
    expect(broadcastPageLimit(0)).toBe(1);
    expect(MESSAGE_BROADCAST_MAX_WINDOW_PAGES).toBe(10);

    expect(isShortAuthPage(199, 200)).toBe(true);
    expect(isShortAuthPage(200, 200)).toBe(false);
    expect(isShortAuthPage(49, 50)).toBe(true);
    expect(isShortAuthPage(50, 50)).toBe(false);
    expect(isShortAuthPage(0, 1)).toBe(true);
    expect(isShortAuthPage(1, 1)).toBe(false);
    expect(isShortAuthPage(0, 500)).toBe(true);

    const subs = Array.from({ length: 7 }, (_, index) => `sub-${index}`);
    expect(splitAudienceBatches(subs, 3)).toEqual([
      ["sub-0", "sub-1", "sub-2"],
      ["sub-3", "sub-4", "sub-5"],
      ["sub-6"],
    ]);
    expect(splitAudienceBatches(subs, 0)).toHaveLength(7);
    expect(splitAudienceBatches([], 3)).toEqual([]);
    expect(splitAudienceBatches(subs, 100_000)).toEqual([subs]);

    expect(truncateBroadcastError("x".repeat(600))).toHaveLength(512);
    expect(truncateBroadcastError("x".repeat(600)).endsWith("...")).toBe(true);
    expect(truncateBroadcastError("short")).toBe("short");
  });
});
