import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, listUsers: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getMessageSettings: vi.fn(),
    createGroup: vi.fn(),
    getGroup: vi.fn(),
    deleteGroup: vi.fn(),
    batchGroupMembers: vi.fn(),
    sendGroupMessage: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import {
  listUsers,
  type IdentityList,
  type IdentityUser,
} from "@/lib/auth-client";
import {
  MessageServiceError,
  batchGroupMembers,
  createGroup,
  deleteGroup,
  getGroup,
  getMessageSettings,
  sendGroupMessage,
} from "@/lib/message-client";
import { deriveBroadcastLabel } from "@/lib/message-groups";
import {
  broadcastIdempotencyKey,
  findBroadcastRecord,
  readBroadcastRecords,
  saveBroadcastRecord,
  newBroadcastRecord,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import {
  makeAppUser,
  makeIdentity,
  makeMessage,
  makeMessageSettings,
} from "@/test/message-fixtures";
import {
  abandonBroadcastAction,
  advanceBroadcastAction,
  startBroadcastAction,
} from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockIsAdmin = vi.mocked(isAdmin);
const mockListUsers = vi.mocked(listUsers);
const mockSettings = vi.mocked(getMessageSettings);
const mockCreate = vi.mocked(createGroup);
const mockGetGroup = vi.mocked(getGroup);
const mockDelete = vi.mocked(deleteGroup);
const mockBatch = vi.mocked(batchGroupMembers);
const mockSend = vi.mocked(sendGroupMessage);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const NOW_MS = 1_800_000_000_000;
const NOW = 1_800_000_000;
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const GROUP_ID = "44444444-4444-4444-8444-444444444444";
const MESSAGE_ID = "77777777-7777-4777-8777-777777777777";

function adminUser() {
  return makeAppUser({ sub: "sub-viewer", role: "admin" });
}

function group(overrides: Record<string, unknown> = {}) {
  const id = (overrides.broadcastId as string | undefined) ?? ADMIN_ID;
  return {
    id: GROUP_ID,
    label: deriveBroadcastLabel(id),
    kind: "list" as const,
    postPolicy: "owners" as const,
    memberVisibility: "owners" as const,
    memberLimit: 100_000,
    memberCount: 1,
    membershipVersion: 1,
    role: "owner" as const,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function settingsWith(overrides: Record<string, number> = {}) {
  const base = makeMessageSettings();
  return {
    ...base,
    settings: { ...base.settings, ...overrides },
  };
}

function seedRecord(
  broadcastId = ADMIN_ID,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  const record = { ...newBroadcastRecord(broadcastId, NOW), ...overrides };
  saveBroadcastRecord(record, NOW);
  return record;
}

function storedRecord(broadcastId = ADMIN_ID): MessageBroadcastRecord | null {
  return findBroadcastRecord(broadcastId, readBroadcastRecords(NOW));
}

function formData(entries: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function identityPage(
  items: IdentityUser[],
  limit = 50,
  offset = 0,
  total = items.length,
): IdentityList {
  return { items, total, limit, offset };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  config.clear();
  mockIsAdmin.mockResolvedValue(true);
  mockUser.mockResolvedValue(adminUser());
  mockToken.mockResolvedValue("session-token");
  mockSettings.mockResolvedValue(settingsWith());
  mockListUsers.mockResolvedValue(identityPage([]));
  mockCreate.mockResolvedValue({ group: group(), created: true });
  mockGetGroup.mockResolvedValue({ group: group({ memberCount: 1 }) });
  mockDelete.mockResolvedValue({ group: group() });
  mockBatch.mockResolvedValue({
    added: 1,
    removed: 0,
    unchanged: 0,
    memberCount: 2,
    membershipVersion: 2,
  });
  mockSend.mockResolvedValue({
    message: makeMessage({ id: MESSAGE_ID }),
    idempotentReplay: false,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startBroadcastAction", () => {
  it("requires an admin and session", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await startBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    mockUser.mockResolvedValueOnce(null);
    expect(await startBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "Your session expired. Sign in again.",
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("creates a scanning record and owner-only private reserved group, then redirects", async () => {
    await startBroadcastAction(null, formData());
    const records = readBroadcastRecords(NOW);
    expect(records).toHaveLength(1);
    const record = records[0]!;
    expect(record.broadcastId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(record.status).toBe("scanning");
    expect(record.groupId).toBe(GROUP_ID);
    expect(record.label).toBe(deriveBroadcastLabel(record.broadcastId));
    expect(mockCreate).toHaveBeenCalledWith(
      "session-token",
      { scope: "all", maxMembers: 100_000 },
      {
        label: record.label,
        kind: "list",
        postPolicy: "owners",
        memberVisibility: "owners",
        memberLimit: 100_000,
      },
    );
    expect(mockRedirect).toHaveBeenCalledWith(
      `/admin/messages/broadcast?broadcast=${encodeURIComponent(record.broadcastId)}`,
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/broadcast");
  });

  it("stops on label collision or create failure with no redirect", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreate.mockResolvedValueOnce({ group: group(), created: false });
    const collision = await startBroadcastAction(null, formData());
    expect(collision).toMatchObject({ success: false, broadcastId: expect.any(String) });
    expect(collision.error).toContain("collided");
    expect(collision.error).toContain("Start a new broadcast");
    expect(storedRecord(collision.broadcastId!)?.status).toBe("stopped");
    expect(mockRedirect).not.toHaveBeenCalled();

    mockCreate.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "group_label_taken" }),
    );
    const failed = await startBroadcastAction(null, formData());
    expect(failed.success).toBe(false);
    expect(storedRecord(failed.broadcastId!)?.status).toBe("stopped");
    expect(storedRecord(failed.broadcastId!)?.lastError).toBe(
      "That group label is already in use.",
    );
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns a limit error before creating a record when settings are unavailable", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_members: 0 }));
    expect(await startBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(readBroadcastRecords(NOW)).toEqual([]);
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe("advanceBroadcastAction validation, terminals, and group creation", () => {
  it("rejects invalid/missing ids and missing records", async () => {
    expect(await advanceBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "Start a new broadcast to continue.",
    });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: "bad" }))).toEqual({
      success: false,
      error: "Start a new broadcast to continue.",
    });
    const missing = "22222222-2222-4222-8222-222222222222";
    expect(await advanceBroadcastAction(null, formData({ broadcastId: missing }))).toEqual({
      success: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    });
  });

  it("never resumes terminal states", async () => {
    for (const status of ["sent", "no_recipients", "stopped", "abandoned"] as const) {
      const id = "33333333-3333-4333-8333-333333333333";
      config.clear();
      seedRecord(id, {
        status,
        ...(status === "stopped" ? { lastError: "boom" } : {}),
      });
      const result = await advanceBroadcastAction(null, formData({ broadcastId: id }));
      expect(result.success).toBe(false);
      expect(result.broadcastId).toBe(id);
      if (status === "stopped") expect(result.error).toContain("boom");
      expect(mockListUsers).not.toHaveBeenCalled();
      expect(mockSend).not.toHaveBeenCalled();
    }
  });

  it("creates a missing group for a record lacking groupId and stops on rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID);
    mockCreate.mockResolvedValueOnce({ group: group({ memberCount: 1 }), created: false });
    const stopped = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(stopped.success).toBe(false);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.groupId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID);
    mockCreate.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "group_label_taken" }),
    );
    await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(storedRecord()?.status).toBe("stopped");
    warn.mockRestore();
  });

  it("stops when group metadata verification fails or the group call errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    for (const badGroup of [
      { label: "other" },
      { deletedAt: NOW },
      { postPolicy: "members" },
      { memberVisibility: "members" },
      { kind: "room" },
    ]) {
      config.clear();
      seedRecord(ADMIN_ID, { groupId: GROUP_ID });
      mockGetGroup.mockResolvedValueOnce({ group: group(badGroup) });
      const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
      expect(result.success).toBe(false);
      expect(storedRecord()?.status).toBe("stopped");
      expect(storedRecord()?.lastError).toContain("no longer matches");
    }

    config.clear();
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockGetGroup.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const failed = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(failed.success).toBe(false);
    expect(storedRecord()?.status).toBe("stopped");
    expect(mockListUsers).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("advanceBroadcastAction scanning, ingestion, and send", () => {
  function users(count: number, start = 0) {
    return Array.from({ length: count }, (_, index) =>
      makeIdentity({
        sub: `sub-${String(start + index).padStart(4, "0")}`,
        username: `user${start + index}.name`,
        name: `User ${start + index}`,
      }),
    );
  }

  it("scans bounded auth pages, uses a short page to complete, verifies member count, and sends once with the broadcast key", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockSettings.mockResolvedValueOnce(
      settingsWith({ max_group_members: 10, max_group_batch_recipients: 5 }),
    );
    mockListUsers
      .mockResolvedValueOnce(
        identityPage(
          [
            makeIdentity({ sub: "sub-viewer", username: "viewer" }),
            ...users(3, 0),
            makeIdentity({ sub: "sub-banned", username: "banned.user", bannedUntil: NOW + 100 }),
          ],
          5,
          0,
          9,
        ),
      )
      .mockResolvedValueOnce(
        identityPage(
          [
            makeIdentity({ sub: "sub-0000", username: "user0.name" }),
            makeIdentity({ sub: "sub-0003", username: "user3.name" }),
            makeIdentity({ sub: "sub-deleted", username: "deleted.user", deletedAt: "2026-01-01T00:00:00Z" }),
            makeIdentity({ sub: "sub-inactive", username: "inactive.user", isActive: false }),
          ],
          5,
          5,
          9,
        ),
      );
    mockGetGroup
      .mockResolvedValueOnce({ group: group({ memberCount: 1 }) })
      .mockResolvedValueOnce({ group: group({ memberCount: 5 }) });

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 4 recipient(s).",
    });
    expect(mockListUsers).toHaveBeenNthCalledWith(1, 5, 0);
    expect(mockListUsers).toHaveBeenNthCalledWith(2, 5, 5);
    expect(mockBatch).toHaveBeenCalledWith(
      "session-token",
      { scope: "all", maxMembers: 10 },
      GROUP_ID,
      { add: ["sub-0000", "sub-0001", "sub-0002", "sub-0003"] },
    );
    expect(mockSend).toHaveBeenCalledWith("session-token", 100_000, GROUP_ID, {
      kind: "demo_note",
      subject: "Admin broadcast",
      body: "An administrative broadcast was sent to all eligible users.",
      idempotencyKey: broadcastIdempotencyKey(ADMIN_ID),
      forwardToEmail: false,
    });
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
    expect(storedRecord()).toMatchObject({
      status: "sent",
      groupId: GROUP_ID,
      authOffset: 10,
      eligibleCount: 4,
      messageId: MESSAGE_ID,
    });
  });

  it("returns a resumable scanning result after a full 10-page window and advances only after all batches succeed", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    const pages = new Map<number, ReturnType<typeof users>>();
    for (let page = 0; page < 10; page += 1) pages.set(page * 200, users(200, page * 200));
    mockListUsers.mockImplementation(async (limit = 200, offset = 0) =>
      identityPage(pages.get(offset) ?? [], limit, offset),
    );
    mockBatch.mockResolvedValue({
      added: 1,
      removed: 0,
      unchanged: 0,
      memberCount: 2001,
      membershipVersion: 2,
    });

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Scanned 10 auth page(s); added 2000 eligible member(s). Continue scanning.",
    });
    expect(mockListUsers).toHaveBeenCalledTimes(10);
    expect(mockBatch).toHaveBeenCalledTimes(2);
    expect(mockGetGroup).toHaveBeenCalledTimes(1);
    expect(mockSend).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      authOffset: 2000,
      eligibleCount: 2000,
    });

    mockListUsers.mockReset();
    mockListUsers.mockResolvedValueOnce(identityPage([]));
    mockGetGroup.mockResolvedValue({ group: group({ memberCount: 2001 }) });
    seedRecord(ADMIN_ID, { groupId: GROUP_ID, authOffset: 2000, eligibleCount: 2000 });
    const continued = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(mockListUsers).toHaveBeenCalledWith(200, 2000);
    expect(continued).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 2000 recipient(s).",
    });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      authOffset: 2200,
      eligibleCount: 2000,
    });
  });

  it("refuses to advance a broadcast group the admin has not joined", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockGetGroup.mockResolvedValueOnce({ group: group({ role: null }) });
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "Join the broadcast group before continuing this broadcast.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(mockListUsers).not.toHaveBeenCalled();
  });

  it("stops safely when the auth user count changes between scan windows", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID, authTotal: 10 });
    mockListUsers.mockResolvedValueOnce({
      items: users(2),
      total: 11,
      limit: 200,
      offset: 0,
    });
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("user list changed");
    expect(storedRecord()?.status).toBe("stopped");
    expect(mockBatch).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("stops safely when the auth user count changes within one scan window", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockListUsers
      .mockResolvedValueOnce({ items: users(200), total: 200, limit: 200, offset: 0 })
      .mockResolvedValueOnce({ items: users(200), total: 201, limit: 200, offset: 200 });
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("user list changed");
    expect(storedRecord()?.status).toBe("stopped");
    expect(mockBatch).not.toHaveBeenCalled();
  });

  it("keeps the record resumable when scanning fails or a batch overflows the member cap", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockListUsers.mockRejectedValueOnce(new Error("auth down"));
    const scanFailure = await advanceBroadcastAction(
      null,
      formData({ broadcastId: ADMIN_ID }),
    );
    expect(scanFailure).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "The broadcast could not scan users right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");

    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockBatch.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "group_member_limit" }),
    );
    const batchFailure = await advanceBroadcastAction(
      null,
      formData({ broadcastId: ADMIN_ID }),
    );
    expect(batchFailure.success).toBe(false);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.lastError).toContain("exceeded");
    expect(storedRecord()?.eligibleCount).toBe(0);
    warn.mockRestore();
  });

  it("marks no_recipients and verifies count mismatch before sending", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockListUsers.mockResolvedValueOnce(
      identityPage([
        makeIdentity({ sub: "sub-viewer", username: "viewer" }),
        makeIdentity({ sub: "sub-ban", username: "ban", bannedUntil: NOW + 10 }),
      ]),
    );
    mockGetGroup.mockResolvedValueOnce({ group: group({ memberCount: 1 }) });
    expect(
      await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID })),
    ).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "No eligible recipients were found; no message was sent.",
    });
    expect(mockSend).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("no_recipients");

    config.clear();
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockListUsers.mockResolvedValueOnce(identityPage(users(2)));
    mockGetGroup
      .mockResolvedValueOnce({ group: group({ memberCount: 1 }) })
      .mockResolvedValueOnce({ group: group({ memberCount: 99 }) });
    const mismatch = await advanceBroadcastAction(
      null,
      formData({ broadcastId: ADMIN_ID }),
    );
    expect(mismatch.success).toBe(false);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.lastError).toContain("did not match");
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("stops on idempotency conflict/expiry send failures but keeps transient send failures resumable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const code of ["idempotency_conflict", "idempotency_expired"]) {
      config.clear();
      seedRecord(ADMIN_ID, { groupId: GROUP_ID });
      mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
      mockGetGroup
        .mockResolvedValueOnce({ group: group({ memberCount: 1 }) })
        .mockResolvedValueOnce({ group: group({ memberCount: 2 }) });
      mockSend.mockRejectedValueOnce(
        new MessageServiceError({ source: "message", status: 409, code }),
      );
      const result = await advanceBroadcastAction(
        null,
        formData({ broadcastId: ADMIN_ID }),
      );
      expect(result.success).toBe(false);
      expect(storedRecord()?.status).toBe("stopped");
      expect(storedRecord()?.messageId).toBeUndefined();
    }

    config.clear();
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockGetGroup
      .mockResolvedValueOnce({ group: group({ memberCount: 1 }) })
      .mockResolvedValueOnce({ group: group({ memberCount: 2 }) });
    mockSend.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    const transient = await advanceBroadcastAction(
      null,
      formData({ broadcastId: ADMIN_ID }),
    );
    expect(transient).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "The message service is unavailable. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.eligibleCount).toBe(1);
    expect(storedRecord()?.authOffset).toBe(200);
    warn.mockRestore();
  });

  it("returns a safe limit error before scanning when settings are unavailable", async () => {
    mockSettings.mockResolvedValueOnce(
      settingsWith({ max_group_batch_recipients: 0 }),
    );
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    expect(
      await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID })),
    ).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(mockListUsers).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("scanning");
  });
});

describe("abandonBroadcastAction", () => {
  it("requires admin and a valid record", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await abandonBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: "bad" }))).toEqual({
      success: false,
      error: "Start a new broadcast to continue.",
    });
    const missing = "55555555-5555-4555-8555-555555555555";
    expect(await abandonBroadcastAction(null, formData({ broadcastId: missing }))).toEqual({
      success: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    });
  });

  it("refuses terminal records and abandons scanning records with best-effort group cleanup", async () => {
    seedRecord(ADMIN_ID, { groupId: GROUP_ID, status: "sent" });
    const terminal = await abandonBroadcastAction(
      null,
      formData({ broadcastId: ADMIN_ID }),
    );
    expect(terminal.success).toBe(false);
    expect(terminal.error).toContain("already sent");
    expect(mockDelete).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID, { groupId: GROUP_ID });
    mockDelete.mockRejectedValueOnce(new Error("delete failed"));
    expect(
      await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID })),
    ).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(mockDelete).toHaveBeenCalledWith(
      "session-token",
      { scope: "all", maxMembers: 100_000 },
      GROUP_ID,
    );
    expect(storedRecord()?.status).toBe("abandoned");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/broadcast");

    config.clear();
    seedRecord(ADMIN_ID);
    await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });
});
