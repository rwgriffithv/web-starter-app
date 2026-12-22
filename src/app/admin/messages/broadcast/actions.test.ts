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
    createAudience: vi.fn(),
    getAudience: vi.fn(),
    addAudienceEntries: vi.fn(),
    sealAudience: vi.fn(),
    deleteAudience: vi.fn(),
    sendAudienceMessage: vi.fn(),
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
  addAudienceEntries,
  createAudience,
  deleteAudience,
  getAudience,
  getMessageSettings,
  sealAudience,
  sendAudienceMessage,
  type AudienceMetadata,
  type ConversationResult,
} from "@/lib/message-client";
import { broadcastIdempotencyKey } from "@/lib/message-broadcasts";
import {
  findBroadcastRecord,
  newBroadcastRecord,
  readBroadcastRecords,
  saveBroadcastRecord,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import {
  makeAppUser,
  makeIdentity,
  makeMessage,
  makeMessageSettings,
} from "@/test/message-fixtures";
import {
  AUDIENCE_LIMIT_MESSAGE,
  IDEMPOTENCY_EXPIRED_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
} from "@/app/messages/error-message";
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
const mockCreateAudience = vi.mocked(createAudience);
const mockGetAudience = vi.mocked(getAudience);
const mockAddEntries = vi.mocked(addAudienceEntries);
const mockSeal = vi.mocked(sealAudience);
const mockDeleteAudience = vi.mocked(deleteAudience);
const mockSendAudience = vi.mocked(sendAudienceMessage);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const NOW_MS = 1_800_000_000_000;
const NOW = 1_800_000_000;
const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
const AUDIENCE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MESSAGE_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_SUB = "sub-viewer";
const BUDGET = 100_000;

function adminUser() {
  return makeAppUser({ sub: ADMIN_SUB, role: "admin" });
}

function settingsWith(overrides: Record<string, number> = {}) {
  const base = makeMessageSettings();
  return {
    ...base,
    settings: { ...base.settings, ...overrides },
  };
}

function explicitAudience(overrides: Partial<AudienceMetadata> = {}): AudienceMetadata {
  return {
    id: AUDIENCE_ID,
    kind: "explicit",
    state: "collecting",
    entryCount: 0,
    createdAt: NOW,
    ...overrides,
  };
}

function sealedAudience(targetCount: number, overrides: Partial<AudienceMetadata> = {}): AudienceMetadata {
  return explicitAudience({
    state: "sealed",
    entryCount: targetCount,
    targetCount,
    sealedAt: NOW,
    ...overrides,
  });
}

function sentAudience(
  targetCount: number,
  messageId: string | null = MESSAGE_ID,
  overrides: Partial<AudienceMetadata> = {},
): AudienceMetadata {
  return explicitAudience({
    state: "sent",
    entryCount: targetCount,
    targetCount,
    sealedAt: NOW,
    sentAt: NOW,
    ...(messageId === null ? {} : { messageId }),
    ...overrides,
  });
}

function sentConversation(targetCount = 1): ConversationResult {
  return {
    message: makeMessage({ id: MESSAGE_ID }),
    fanout: {
      state: "pending",
      audienceKind: "explicit",
      recipientLimit: BUDGET,
      targetCount,
      deliveredCount: 0,
      attempts: 0,
    },
    idempotentReplay: false,
  };
}

function seedRecord(
  broadcastId = ADMIN_ID,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  const record = { ...newBroadcastRecord(broadcastId, ADMIN_SUB, NOW), ...overrides };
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
  limit = 200,
  offset = 0,
  total = items.length,
): IdentityList {
  return { items, total, limit, offset };
}

function users(count: number, start = 0) {
  return Array.from({ length: count }, (_, index) =>
    makeIdentity({
      sub: `sub-${String(start + index).padStart(4, "0")}`,
      username: `user${start + index}.name`,
      name: `User ${start + index}`,
    }),
  );
}

function serviceError(code: string, status: number): MessageServiceError {
  return new MessageServiceError({ source: "message", status, code });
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
  mockCreateAudience.mockResolvedValue({ audience: explicitAudience(), created: true });
  mockGetAudience.mockResolvedValue(explicitAudience());
  mockAddEntries.mockResolvedValue({ added: 1, unchanged: 0, entryCount: 1 });
  mockSeal.mockResolvedValue(sealedAudience(1));
  mockDeleteAudience.mockResolvedValue({ success: true });
  mockSendAudience.mockResolvedValue(sentConversation(1));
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
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(readBroadcastRecords(NOW)).toEqual([]);
  });

  it("sweeps terminal non-sent audiences before creating a new explicit audience, then redirects", async () => {
    seedRecord(ADMIN_ID, {
      status: "stopped",
      audienceId: "old-audience-1",
      lastError: "previous",
    });
    await startBroadcastAction(null, formData());

    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, "old-audience-1");
    expect(storedRecord(ADMIN_ID)?.audienceId).toBeUndefined();

    expect(mockCreateAudience).toHaveBeenCalledTimes(1);
    const [token, maxRecipients, input] = mockCreateAudience.mock.calls[0]!;
    expect(token).toBe("session-token");
    expect(maxRecipients).toBe(BUDGET);
    const clientKey = (input as { clientKey?: string }).clientKey;
    expect(clientKey).toMatch(/^broadcast:[0-9a-f-]{36}$/i);

    const records = readBroadcastRecords(NOW);
    expect(records).toHaveLength(2);
    const created = records.find((record) => record.broadcastId !== ADMIN_ID)!;
    expect(created).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: ADMIN_SUB,
      authOffset: 0,
      eligibleCount: 0,
      entryCount: 0,
    });
    expect(clientKey).toBe(broadcastIdempotencyKey(created.broadcastId));
    expect(mockRedirect).toHaveBeenCalledWith(
      `/admin/messages/broadcast?broadcast=${encodeURIComponent(created.broadcastId)}`,
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/broadcast");
  });

  it("sweeps only the current admin's records and leaves another admin's record untouched", async () => {
    const otherId = "22222222-2222-4222-8222-222222222222";
    seedRecord(otherId, {
      status: "stopped",
      audienceId: "other-audience-1",
      excludeAuthSub: "sub-other-admin",
    });
    seedRecord(ADMIN_ID, {
      status: "stopped",
      audienceId: "own-audience-1",
      excludeAuthSub: ADMIN_SUB,
    });

    await startBroadcastAction(null, formData());

    expect(mockDeleteAudience).toHaveBeenCalledTimes(1);
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, "own-audience-1");
    expect(storedRecord(otherId)?.audienceId).toBe("other-audience-1");
    expect(storedRecord(otherId)?.status).toBe("stopped");
    expect(storedRecord(ADMIN_ID)?.audienceId).toBeUndefined();
    expect(mockCreateAudience).toHaveBeenCalledTimes(1);
    expect(mockRedirect).toHaveBeenCalled();
  });

  it("refuses to create a new audience when the cleanup sweep fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { status: "no_recipients", audienceId: "old-audience-1" });
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));

    const result = await startBroadcastAction(null, formData());
    expect(result).toEqual({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(readBroadcastRecords(NOW)).toHaveLength(1);
    expect(storedRecord()?.audienceId).toBe("old-audience-1");
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("stops the new record with audience_limit preserved on structured cap errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateAudience.mockRejectedValueOnce(serviceError("audience_limit", 429));
    const result = await startBroadcastAction(null, formData());
    expect(result.success).toBe(false);
    expect(result.broadcastId).toEqual(expect.any(String));
    expect(result.error).toBe(`${AUDIENCE_LIMIT_MESSAGE} Start a new broadcast to send again.`);
    const record = storedRecord(result.broadcastId!)!;
    expect(record.status).toBe("stopped");
    expect(record.audienceId).toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps the scanning record resumable on transient create failure with no orphan link", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const result = await startBroadcastAction(null, formData());
    expect(result).toEqual({
      success: false,
      broadcastId: expect.any(String),
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    const record = storedRecord(result.broadcastId!)!;
    expect(record.status).toBe("scanning");
    expect(record.audienceId).toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();

    mockCreateAudience.mockResolvedValueOnce({
      audience: explicitAudience(),
      created: false,
    });
    mockListUsers.mockResolvedValueOnce(identityPage([makeIdentity({ sub: ADMIN_SUB })]));
    await advanceBroadcastAction(null, formData({ broadcastId: record.broadcastId }));
    expect(mockCreateAudience).toHaveBeenLastCalledWith("session-token", BUDGET, {
      clientKey: broadcastIdempotencyKey(record.broadcastId),
    });
    warn.mockRestore();
  });

  it("returns a limit error before any sweep or record when settings are unavailable", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_members: 0 }));
    expect(await startBroadcastAction(null, formData())).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(readBroadcastRecords(NOW)).toEqual([]);
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });
});

describe("advanceBroadcastAction validation, terminals, and audience setup", () => {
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
      broadcastId: missing,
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
      if (status === "sent") expect(result.error).toContain("already sent");
      if (status === "stopped") expect(result.error).toContain("boom");
      expect(mockGetAudience).not.toHaveBeenCalled();
      expect(mockListUsers).not.toHaveBeenCalled();
      expect(mockSendAudience).not.toHaveBeenCalled();
    }
  });

  it("creates a missing audience with clientKey, scans eligible users, seals, and sends once", async () => {
    seedRecord(ADMIN_ID, { excludeAuthSub: ADMIN_SUB });
    mockListUsers.mockResolvedValueOnce(
      identityPage(
        [
          makeIdentity({ sub: ADMIN_SUB, username: "viewer" }),
          makeIdentity({ sub: "sub-peer", username: "peer" }),
          makeIdentity({ sub: "sub-banned", username: "banned", bannedUntil: NOW + 100 }),
          makeIdentity({
            sub: "sub-deleted",
            username: "deleted",
            deletedAt: "2026-01-01T00:00:00Z",
          }),
          makeIdentity({ sub: "sub-inactive", username: "inactive", isActive: false }),
        ],
        200,
        0,
        5,
      ),
    );

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 1 recipient(s).",
    });
    expect(mockCreateAudience).toHaveBeenCalledWith("session-token", BUDGET, {
      clientKey: broadcastIdempotencyKey(ADMIN_ID),
    });
    expect(mockGetAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(mockListUsers).toHaveBeenCalledWith(200, 0);
    expect(mockAddEntries).toHaveBeenCalledWith(
      "session-token",
      BUDGET,
      AUDIENCE_ID,
      ["sub-peer"],
    );
    expect(mockSeal).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(mockSendAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID, {
      kind: "demo_note",
      subject: "Admin broadcast",
      body: "An administrative broadcast was sent to all eligible users.",
      idempotencyKey: broadcastIdempotencyKey(ADMIN_ID),
      forwardToEmail: false,
    });
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      authOffset: 200,
      eligibleCount: 1,
      entryCount: 1,
      authTotal: 5,
    });
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("rejects non-owner advance before terminal handling or any service call and leaves the record unchanged", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });

    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "Only the admin who started this broadcast can continue or clean it up.",
    });
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockListUsers).not.toHaveBeenCalled();
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });

    // Ownership is checked before terminal handling: a non-owner sees the
    // owner error, not terminal state details.
    config.clear();
    seedRecord(ADMIN_ID, {
      status: "sent",
      messageId: MESSAGE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "Only the admin who started this broadcast can continue or clean it up.",
    });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      excludeAuthSub: "sub-other-admin",
    });
  });

  it("resumes the owner's broadcast and excludes only the initiator while including another admin", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      excludeAuthSub: ADMIN_SUB,
    });
    mockGetAudience.mockResolvedValueOnce(explicitAudience({ entryCount: 0 }));
    mockListUsers.mockResolvedValueOnce(
      identityPage(
        [
          makeIdentity({ sub: ADMIN_SUB }),
          makeIdentity({ sub: "sub-other-admin" }),
          makeIdentity({ sub: "sub-peer" }),
        ],
        200,
        0,
        3,
      ),
    );
    mockAddEntries.mockResolvedValueOnce({ added: 2, unchanged: 0, entryCount: 2 });
    mockSeal.mockResolvedValueOnce(sealedAudience(2));
    mockSendAudience.mockResolvedValueOnce(sentConversation(2));

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result.message).toBe("Broadcast sent to 2 recipient(s).");
    expect(mockAddEntries).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID, [
      "sub-other-admin",
      "sub-peer",
    ]);
    expect(storedRecord()?.excludeAuthSub).toBe(ADMIN_SUB);
    expect(storedRecord()?.status).toBe("sent");
  });

  it("stops and clears the record when the explicit audience is no longer available", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("not_found", 404));
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("no longer available");
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockListUsers).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps transient audience lookup failures resumable and stops structured ones with cleanup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("capability_scope", 403));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured.success).toBe(false);
    expect(structured.error).toContain("service is unavailable");
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    warn.mockRestore();
  });

  it("reconciles a sent audience with or without a message link instead of resending", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(sentAudience(3));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 3 recipient(s).",
    });
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(sentAudience(3, null));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "This broadcast was already sent; its message is no longer available.",
    });
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("sent");
    expect(storedRecord()?.messageId).toBeUndefined();
  });

  it("stops on invalid audience metadata and cleans up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce({
      id: AUDIENCE_ID,
      kind: "group",
      state: "sent",
      groupId: "44444444-4444-4444-8444-444444444444",
      membershipVersion: 1,
      targetCount: 2,
      createdAt: NOW,
      sealedAt: NOW,
      sentAt: NOW,
    });
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result.success).toBe(false);
    expect(result.error).toContain("metadata was invalid");
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(mockSendAudience).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("returns a limit error before scanning when settings are unavailable", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_batch_recipients: 0 }));
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(mockListUsers).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("scanning");
  });
});

describe("advanceBroadcastAction scanning, batches, seal, and send recovery", () => {
  it("scans a full 10-page window, reports service counts, and resumes from sealed data", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockSettings.mockResolvedValueOnce(
      settingsWith({ max_group_members: 10, max_group_batch_recipients: 200 }),
    );
    const pages = new Map<number, IdentityUser[]>();
    for (let page = 0; page < 10; page += 1) pages.set(page * 200, users(200, page * 200));
    mockListUsers.mockImplementation(async (limit = 200, offset = 0) =>
      identityPage(pages.get(offset) ?? [], limit, offset, 2001),
    );
    let totalEntries = 0;
    mockAddEntries.mockImplementation(async (_token, _max, _id, add) => {
      totalEntries += add.length;
      return { added: add.length, unchanged: 0, entryCount: totalEntries };
    });

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Scanned 10 auth page(s); added 2000 eligible member(s). Continue scanning.",
    });
    expect(mockListUsers).toHaveBeenCalledTimes(10);
    expect(mockAddEntries).toHaveBeenCalledTimes(10);
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      authOffset: 2000,
      eligibleCount: 2000,
      entryCount: 2000,
      authTotal: 2001,
    });

    mockListUsers.mockReset();
    mockListUsers.mockResolvedValueOnce(identityPage([], 200, 2000, 2001));
    mockGetAudience.mockResolvedValueOnce(explicitAudience({ entryCount: 2000 }));
    mockSeal.mockResolvedValueOnce(sealedAudience(2000));
    mockSendAudience.mockResolvedValueOnce(sentConversation(2000));

    const continued = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(mockListUsers).toHaveBeenCalledWith(200, 2000);
    expect(continued).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 2000 recipient(s).",
    });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      authOffset: 2200,
      eligibleCount: 2000,
      entryCount: 2000,
    });
  });

  it("stops safely when the auth user count changes between or within scan windows", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, authTotal: 10 });
    mockListUsers.mockResolvedValueOnce(identityPage(users(2), 200, 0, 11));
    const between = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(between.success).toBe(false);
    expect(between.error).toContain("user list changed");
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsers
      .mockResolvedValueOnce(identityPage(users(200, 0), 200, 0, 200))
      .mockResolvedValueOnce(identityPage(users(200, 200), 200, 200, 201));
    const within = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(within.success).toBe(false);
    expect(within.error).toContain("user list changed");
    expect(storedRecord()?.status).toBe("stopped");
    expect(mockAddEntries).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("keeps scanning failures resumable and stops structured batch failures with cleanup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsers.mockRejectedValueOnce(new Error("auth down"));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "The broadcast could not scan users right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");

    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.eligibleCount).toBe(0);
    expect(storedRecord()?.authOffset).toBe(0);
    expect(mockDeleteAudience).not.toHaveBeenCalled();

    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("audience_limit", 429));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured.success).toBe(false);
    expect(structured.error).toBe(
      `${AUDIENCE_LIMIT_MESSAGE} Start a new broadcast to send again.`,
    );
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("capability_scope", 403));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const retained = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retained.success).toBe(false);
    expect(retained.error).toContain("Pending audience cleanup will retry");
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);
    warn.mockRestore();
  });

  it("keeps transient seal failures resumable and stops structured seal failures with cleanup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockResolvedValueOnce({ added: 1, unchanged: 0, entryCount: 1 });
    mockSeal.mockRejectedValueOnce(serviceError("unavailable", 503));
    const transient = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(transient).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()).toMatchObject({ authOffset: 200, eligibleCount: 1, entryCount: 1 });
    expect(mockSendAudience).not.toHaveBeenCalled();

    mockListUsers.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockResolvedValueOnce({ added: 0, unchanged: 1, entryCount: 1 });
    mockSeal.mockRejectedValueOnce(serviceError("capability_scope", 403));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured.success).toBe(false);
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    warn.mockRestore();
  });

  it("marks zero eligible recipients as no_recipients, cleans up the audience, and sweeps retained ids", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, excludeAuthSub: ADMIN_SUB });
    mockListUsers.mockResolvedValueOnce(identityPage([makeIdentity({ sub: ADMIN_SUB })], 200, 0, 1));
    mockGetAudience.mockResolvedValueOnce(explicitAudience());
    mockSeal.mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));

    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "No eligible recipients were found; no message was sent.",
    });
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("no_recipients");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, excludeAuthSub: ADMIN_SUB });
    mockListUsers.mockResolvedValueOnce(identityPage([], 200, 0, 0));
    mockSeal.mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const retained = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retained).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error:
        "No eligible recipients were found, but audience cleanup could not be completed. Try starting a new broadcast to retry cleanup.",
    });
    expect(storedRecord()?.status).toBe("no_recipients");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    // The next broadcast sweeps the retained terminal audience before creating a new one.
    mockListUsers.mockReset();
    mockListUsers.mockResolvedValueOnce(identityPage([], 200, 0, 0));
    mockDeleteAudience.mockResolvedValueOnce({ success: true });
    await startBroadcastAction(null, formData());
    expect(mockDeleteAudience).toHaveBeenLastCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord(ADMIN_ID)?.audienceId).toBeUndefined();
    expect(readBroadcastRecords(NOW)).toHaveLength(2);
    warn.mockRestore();
  });

  it("skips scanning for a sealed audience and sends with transient retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 2 });
    mockGetAudience.mockResolvedValueOnce(sealedAudience(2));
    mockSendAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const transient = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(transient).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(mockListUsers).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    mockGetAudience.mockResolvedValueOnce(sealedAudience(2));
    mockSendAudience.mockResolvedValueOnce(sentConversation(2));
    const retried = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retried).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 2 recipient(s).",
    });
    expect(mockListUsers).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("sent");
    expect(storedRecord()?.messageId).toBe(MESSAGE_ID);
    warn.mockRestore();
  });

  it("reconciles structured send failures through GET before stopping or cleaning up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const resetSendMocks = () => {
      mockGetAudience.mockReset();
      mockSendAudience.mockReset();
      mockDeleteAudience.mockReset();
      mockDeleteAudience.mockResolvedValue({ success: true });
    };

    // Idempotency conflict but the message was committed -> reconcile sent.
    resetSendMocks();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sentAudience(1));
    mockSendAudience.mockRejectedValueOnce(serviceError("idempotency_conflict", 409));
    const reconciled = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(reconciled).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 1 recipient(s).",
    });
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });

    // Expired idempotency and audience still sealed -> stop and clean up.
    config.clear();
    resetSendMocks();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sealedAudience(1));
    mockSendAudience.mockRejectedValueOnce(serviceError("idempotency_expired", 410));
    const stopped = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(stopped.success).toBe(false);
    expect(stopped.error).toBe(
      `${IDEMPOTENCY_EXPIRED_MESSAGE} Start a new broadcast to send again.`,
    );
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");

    // Reconcile finds a zero-target sealed audience -> finish as no_recipients.
    config.clear();
    resetSendMocks();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    mockSendAudience.mockRejectedValueOnce(serviceError("no_recipients", 400));
    const noRecipients = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(noRecipients.success).toBe(true);
    expect(noRecipients.message).toBe("No eligible recipients were found; no message was sent.");
    expect(storedRecord()?.status).toBe("no_recipients");

    // Missing audience after failed send -> stop with reason and clear the id.
    config.clear();
    resetSendMocks();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockRejectedValueOnce(serviceError("not_found", 404));
    mockSendAudience.mockRejectedValueOnce(serviceError("invalid_state", 409));
    const missing = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(missing.success).toBe(false);
    expect(missing.error).toContain("no longer available");
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    warn.mockRestore();
  });
});

describe("abandonBroadcastAction", () => {
  it("requires admin and a valid record, and refuses terminal records", async () => {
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
      broadcastId: missing,
      error: "This broadcast record is not available. Start a new broadcast.",
    });
    seedRecord(ADMIN_ID, { status: "sent" });
    const terminal = await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(terminal.success).toBe(false);
    expect(terminal.error).toContain("already sent");
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("rejects non-owner abandon before terminal handling and leaves the record unchanged", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "Only the admin who started this broadcast can continue or clean it up.",
    });
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });

    config.clear();
    seedRecord(ADMIN_ID, {
      status: "stopped",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: "Only the admin who started this broadcast can continue or clean it up.",
    });
    expect(storedRecord()).toMatchObject({
      status: "stopped",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("marks records without an audience id abandoned without remote calls", async () => {
    seedRecord(ADMIN_ID);
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("reconciles a sent audience via GET before marking abandoned", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(sentAudience(2));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 2 recipient(s).",
    });
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(sentAudience(2, null));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "This broadcast was already sent; its message is no longer available.",
    });
    expect(storedRecord()?.status).toBe("sent");
    expect(storedRecord()?.messageId).toBeUndefined();
  });

  it("abandons when the audience is already gone or keeps resumable on GET failure", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const failure = await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(failure).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);
  });

  it("deletes an open audience, reconciles invalid_state to sent, and retains transient cleanup failures", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(explicitAudience());
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBeUndefined();

    // DELETE invalid_state means a concurrent send won: GET and reconcile sent.
    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience
      .mockResolvedValueOnce(explicitAudience())
      .mockResolvedValueOnce(sentAudience(1));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("invalid_state", 409));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast sent to 1 recipient(s).",
    });
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });
    expect(storedRecord()?.audienceId).toBeUndefined();

    // Transient DELETE failure retains audienceId for the cleanup sweep.
    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(explicitAudience());
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message:
        "Broadcast abandoned. Pending audience cleanup will retry before the next broadcast.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    // The next start sweeps the retained audience before creating a new one.
    mockDeleteAudience.mockResolvedValueOnce({ success: true });
    mockListUsers.mockReset();
    mockListUsers.mockResolvedValue(identityPage([]));
    await startBroadcastAction(null, formData());
    expect(mockDeleteAudience).toHaveBeenLastCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord(ADMIN_ID)?.audienceId).toBeUndefined();
  });

  it("abandons when DELETE reports the audience already gone", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockResolvedValueOnce(sealedAudience(2));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBeUndefined();
  });
});
