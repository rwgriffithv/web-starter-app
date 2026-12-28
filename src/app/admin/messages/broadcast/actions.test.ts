import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = new Map<string, string>();
vi.mock("@/lib/site-config", () => ({
  getSiteConfig: vi.fn((key: string) => config.get(key)),
  setSiteConfig: vi.fn((key: string, value: string) => {
    config.set(key, value);
  }),
  transactSiteConfig: vi.fn((key: string, fn: (raw: string | undefined) => unknown) => {
    const outcome = fn(config.get(key)) as { result: unknown; next?: string };
    if (outcome.next !== undefined) config.set(key, outcome.next);
    return outcome.result;
  }),
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, listUsersPage: vi.fn() };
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
  AuthServiceError,
  listUsersPage,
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
import {
  MESSAGE_BROADCASTS_CONFIG_KEY,
  broadcastIdempotencyKey,
  findBroadcastRecord,
  newBroadcastRecord,
  readBroadcastRecords,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import { buildPlaintextEnvelope } from "@/lib/message-crypto-protocol";
import {
  makeAppUser,
  makeIdentity,
  makeMessage,
  makeMessageSettings,
} from "@/test/message-fixtures";
import {
  IDEMPOTENCY_EXPIRED_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from "@/app/messages/error-message";
import {
  abandonBroadcastAction,
  advanceBroadcastAction,
  startBroadcastAction,
} from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockIsAdmin = vi.mocked(isAdmin);
const mockListUsersPage = vi.mocked(listUsersPage);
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
const OTHER_ID = "44444444-4444-4444-8444-444444444444";
const START_ID = "66666666-6666-4666-8666-666666666666";
const OLD_ID = "99999999-9999-4999-8999-999999999999";
const AUDIENCE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MESSAGE_ID = "77777777-7777-4777-8777-777777777777";
const ADMIN_SUB = "sub-admin";
const BUDGET = 100_000;
const DEFAULT_SUBJECT = "Admin broadcast";
const DEFAULT_BODY = "An administrative broadcast was sent to all eligible users.";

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

function sealedAudience(
  targetCount: number,
  overrides: Partial<AudienceMetadata> = {},
): AudienceMetadata {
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

function expectedEnvelope(
  broadcastId: string,
  subject = DEFAULT_SUBJECT,
  body = DEFAULT_BODY,
): {
  idempotencyKey: string;
  contentProtection: "plaintext";
  contentEnvelope: string;
  moderationText: string;
  senderDisplayName: string;
} {
  return {
    idempotencyKey: broadcastIdempotencyKey(broadcastId),
    contentProtection: "plaintext",
    contentEnvelope: buildPlaintextEnvelope({ kind: "demo_note", subject, body }),
    moderationText: `${subject}\n${body}`,
    senderDisplayName: "Viewer User",
  };
}

function saveBroadcastRecord(record: MessageBroadcastRecord): void {
  const raw = config.get(MESSAGE_BROADCASTS_CONFIG_KEY);
  const current = raw ? (JSON.parse(raw) as MessageBroadcastRecord[]) : [];
  config.set(
    MESSAGE_BROADCASTS_CONFIG_KEY,
    JSON.stringify([
      ...current.filter((item) => item.broadcastId !== record.broadcastId),
      record,
    ]),
  );
}

function seedRecord(
  broadcastId = ADMIN_ID,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  const record: MessageBroadcastRecord = {
    ...newBroadcastRecord({
      broadcastId,
      excludeAuthSub: ADMIN_SUB,
      subject: DEFAULT_SUBJECT,
      body: DEFAULT_BODY,
      nowSeconds: NOW,
    }),
    ...overrides,
  };
  saveBroadcastRecord(record);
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

function startForm(
  overrides: Record<string, string> = {},
): FormData {
  return formData({
    broadcastId: ADMIN_ID,
    subject: "Maintenance",
    body: "Tonight at 10",
    ...overrides,
  });
}

function identityPage(items: IdentityUser[], nextCursor?: string): IdentityList {
  return {
    items,
    total: items.length,
    limit: 200,
    offset: 0,
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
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
  vi.spyOn(console, "warn").mockImplementation(() => {});
  config.clear();
  mockIsAdmin.mockResolvedValue(true);
  mockUser.mockResolvedValue(adminUser());
  mockToken.mockResolvedValue("session-token");
  mockSettings.mockResolvedValue(settingsWith());
  mockListUsersPage.mockResolvedValue(identityPage([]));
  mockCreateAudience.mockResolvedValue({ audience: explicitAudience(), created: true });
  mockGetAudience.mockResolvedValue(explicitAudience());
  mockAddEntries.mockResolvedValue({ added: 1, unchanged: 0, entryCount: 1 });
  mockSeal.mockResolvedValue(sealedAudience(1));
  mockDeleteAudience.mockResolvedValue({ success: true });
  mockSendAudience.mockResolvedValue(sentConversation(1));
  mockRedirect.mockImplementation((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startBroadcastAction", () => {
  it("requires an admin, user, and session", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    mockUser.mockResolvedValueOnce(null);
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    mockToken.mockResolvedValueOnce(null);
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(readBroadcastRecords(NOW)).toEqual([]);
  });

  it("validates broadcast id and Preset A content boundaries", async () => {
    expect(await startBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      error: "Enter a subject and message to start a broadcast.",
    });
    expect(
      await startBroadcastAction(null, startForm({ broadcastId: "not-a-uuid" })),
    ).toEqual({
      success: false,
      error: "Enter a subject and message to start a broadcast.",
    });
    expect(await startBroadcastAction(null, startForm({ subject: "" }))).toEqual({
      success: false,
      error: "Subject must be 1–200 UTF-8 bytes.",
    });
    expect(await startBroadcastAction(null, startForm({ body: "" }))).toEqual({
      success: false,
      error: "Message must be 1–16,384 UTF-8 bytes.",
    });
    expect(
      await startBroadcastAction(null, startForm({ subject: "x".repeat(201) })),
    ).toEqual({
      success: false,
      error: "Subject must be 1–200 UTF-8 bytes.",
    });
    expect(
      await startBroadcastAction(null, startForm({ body: "x".repeat(16_385) })),
    ).toEqual({
      success: false,
      error: "Message must be 1–16,384 UTF-8 bytes.",
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(readBroadcastRecords(NOW)).toEqual([]);
  });

  it("creates a fresh scanning record and explicit audience, then redirects to the broadcast", async () => {
    await expect(startBroadcastAction(null, startForm())).rejects.toThrow(
      `REDIRECT:/admin/messages/broadcast?broadcast=${encodeURIComponent(ADMIN_ID)}`,
    );
    expect(mockRedirect).toHaveBeenCalledWith(
      `/admin/messages/broadcast?broadcast=${encodeURIComponent(ADMIN_ID)}`,
    );
    expect(mockCreateAudience).toHaveBeenCalledWith("session-token", BUDGET, {
      clientKey: broadcastIdempotencyKey(ADMIN_ID),
    });
    expect(storedRecord()).toMatchObject({
      broadcastId: ADMIN_ID,
      status: "scanning",
      subject: "Maintenance",
      body: "Tonight at 10",
      excludeAuthSub: ADMIN_SUB,
      audienceId: AUDIENCE_ID,
      eligibleCount: 0,
      entryCount: 0,
    });
    expect(storedRecord()).not.toHaveProperty("authCursor");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/broadcast");
    expect(mockRevalidate).toHaveBeenCalledWith(
      `/admin/messages/broadcast?broadcast=${encodeURIComponent(ADMIN_ID)}`,
    );
  });

  it("returns limit errors before sweeping or creating records", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_members: 0 }));
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(readBroadcastRecords(NOW)).toEqual([]);
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("sweeps only the owner's terminal audiences before creating a new audience", async () => {
    seedRecord(OTHER_ID, {
      status: "stopped",
      audienceId: "other-audience",
      excludeAuthSub: "sub-other-admin",
      createdAt: NOW + 2,
      updatedAt: NOW + 2,
    });
    seedRecord(OLD_ID, {
      status: "no_recipients",
      audienceId: "own-audience",
      createdAt: NOW + 1,
      updatedAt: NOW + 1,
    });
    await expect(
      startBroadcastAction(null, startForm({ broadcastId: START_ID })),
    ).rejects.toThrow(
      `REDIRECT:/admin/messages/broadcast?broadcast=${encodeURIComponent(START_ID)}`,
    );
    expect(mockDeleteAudience).toHaveBeenCalledTimes(1);
    expect(mockDeleteAudience).toHaveBeenCalledWith(
      "session-token",
      BUDGET,
      "own-audience",
    );
    expect(storedRecord(OLD_ID)?.audienceId).toBeUndefined();
    expect(storedRecord(OTHER_ID)?.audienceId).toBe("other-audience");
    expect(storedRecord(OTHER_ID)?.status).toBe("stopped");
    expect(storedRecord(START_ID)?.audienceId).toBe(AUDIENCE_ID);
    expect(mockCreateAudience).toHaveBeenCalledTimes(1);
  });

  it("refuses to create when the cleanup sweep fails", async () => {
    seedRecord(ADMIN_ID, { status: "stopped", audienceId: "old-audience" });
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await startBroadcastAction(null, startForm({ broadcastId: START_ID }))).toEqual({
      success: false,
      broadcastId: START_ID,
      error: `${MESSAGE_UNAVAILABLE_MESSAGE} Try again shortly.`,
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(readBroadcastRecords(NOW)).toHaveLength(1);
    expect(storedRecord()?.audienceId).toBe("old-audience");
  });

  it("fails closed with a storage error when stored records are corrupt", async () => {
    config.set(MESSAGE_BROADCASTS_CONFIG_KEY, "not-json");
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      error:
        "Broadcast storage is unavailable or invalid; check stored broadcast records before retrying.",
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("resumes an identical payload and rejects mismatched, foreign, or terminal ids", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    await expect(
      startBroadcastAction(
        null,
        startForm({ subject: DEFAULT_SUBJECT, body: DEFAULT_BODY }),
      ),
    ).rejects.toThrow(
      `REDIRECT:/admin/messages/broadcast?broadcast=${encodeURIComponent(ADMIN_ID)}`,
    );
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(storedRecord()?.revision).toBe(1);

    mockRedirect.mockClear();
    config.clear();
    seedRecord(ADMIN_ID);
    expect(
      await startBroadcastAction(
        null,
        startForm({ subject: DEFAULT_SUBJECT, body: "Changed body" }),
      ),
    ).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error:
        "This broadcast id was already used with different content. Change the content or start a new broadcast.",
    });
    expect(storedRecord()?.body).toBe(DEFAULT_BODY);
    expect(mockCreateAudience).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID, { excludeAuthSub: "sub-other-admin" });
    expect(
      await startBroadcastAction(
        null,
        startForm({ subject: DEFAULT_SUBJECT, body: DEFAULT_BODY }),
      ),
    ).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "This broadcast id belongs to another admin. Start a new broadcast.",
    });
    expect(storedRecord()?.excludeAuthSub).toBe("sub-other-admin");

    config.clear();
    seedRecord(ADMIN_ID, { status: "sent", messageId: MESSAGE_ID });
    expect(
      await startBroadcastAction(
        null,
        startForm({ subject: DEFAULT_SUBJECT, body: DEFAULT_BODY }),
      ),
    ).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      error: "This broadcast was already sent and cannot send again.",
    });
    expect(mockCreateAudience).not.toHaveBeenCalled();
  });

  it("keeps a transient create failure resumable without an orphan audience link", async () => {
    mockCreateAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast audience could not be staged right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockRedirect).not.toHaveBeenCalled();

    mockCreateAudience.mockResolvedValueOnce({
      audience: explicitAudience(),
      created: false,
    });
    mockSeal.mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    const resumed = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(resumed).toMatchObject({ success: true, status: "no_recipients" });
    expect(mockCreateAudience).toHaveBeenLastCalledWith("session-token", BUDGET, {
      clientKey: broadcastIdempotencyKey(ADMIN_ID),
    });
  });

  it("stops a new record when audience creation fails structurally", async () => {
    mockCreateAudience.mockRejectedValueOnce(serviceError("audience_limit", 429));
    expect(await startBroadcastAction(null, startForm())).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error: "The broadcast audience could not be created. Start a new broadcast to send again.",
    });
    expect(storedRecord()).toMatchObject({
      status: "stopped",
      lastError: "The broadcast audience could not be created.",
    });
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
  });
});

describe("advanceBroadcastAction validation, owners, and terminal states", () => {
  it("requires admin/session and rejects missing or invalid ids", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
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
      continue: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    });
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockListUsersPage).not.toHaveBeenCalled();
  });

  it("never resumes terminal states", async () => {
    for (const status of ["sent", "no_recipients", "stopped", "abandoned"] as const) {
      config.clear();
      seedRecord(ADMIN_ID, {
        status,
        ...(status === "stopped" ? { lastError: "boom" } : {}),
      });
      const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
      expect(result.success).toBe(false);
      expect(result.status).toBe(status);
      expect(result.broadcastId).toBe(ADMIN_ID);
      if (status === "sent") expect(result.error).toContain("already sent");
      if (status === "stopped") expect(result.error).toContain("boom");
      expect(mockGetAudience).not.toHaveBeenCalled();
      expect(mockListUsersPage).not.toHaveBeenCalled();
      expect(mockSendAudience).not.toHaveBeenCalled();
    }
  });

  it("rejects non-owner advance before terminal handling or any service call", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error:
        "Only the admin who started this broadcast can continue it. This view is read-only.",
    });
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockListUsersPage).not.toHaveBeenCalled();
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });

    config.clear();
    seedRecord(ADMIN_ID, {
      status: "sent",
      messageId: MESSAGE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      error:
        "Only the admin who started this broadcast can continue it. This view is read-only.",
    });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      excludeAuthSub: "sub-other-admin",
    });
  });

  it("returns limit errors before fetching the audience or scanning", async () => {
    mockSettings.mockResolvedValueOnce(settingsWith({ max_group_batch_recipients: 0 }));
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      error: "The message service limits are unavailable right now. Try again shortly.",
    });
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockListUsersPage).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("scanning");
  });
});

describe("advanceBroadcastAction audience setup and fetch failure handling", () => {
  it("creates a missing audience with clientKey, scans eligible users, seals, and sends once", async () => {
    seedRecord(ADMIN_ID);
    mockListUsersPage.mockResolvedValueOnce(
      identityPage([
        makeIdentity({ sub: ADMIN_SUB, username: "owner" }),
        makeIdentity({ sub: "sub-other-admin", username: "other.admin" }),
        makeIdentity({ sub: "sub-peer", username: "peer" }),
        makeIdentity({ sub: "sub-banned", username: "banned", bannedUntil: NOW + 100 }),
        makeIdentity({
          sub: "sub-deleted",
          username: "deleted",
          deletedAt: "2026-01-01T00:00:00Z",
        }),
        makeIdentity({ sub: "sub-inactive", username: "inactive", isActive: false }),
      ]),
    );
    mockAddEntries.mockResolvedValueOnce({ added: 2, unchanged: 0, entryCount: 2 });
    mockSeal.mockResolvedValueOnce(sealedAudience(2));
    mockSendAudience.mockResolvedValueOnce(sentConversation(2));

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      progress: { advanced: true, entryCount: 2, eligibleCount: 2 },
      message: "Broadcast sent to 2 recipient(s).",
    });
    expect(mockCreateAudience).toHaveBeenCalledWith("session-token", BUDGET, {
      clientKey: broadcastIdempotencyKey(ADMIN_ID),
    });
    expect(mockGetAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(mockListUsersPage).toHaveBeenCalledWith({ limit: 200 });
    expect(mockAddEntries).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID, [
      "sub-other-admin",
      "sub-peer",
    ]);
    expect(mockSeal).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(mockSendAudience).toHaveBeenCalledWith(
      "session-token",
      BUDGET,
      AUDIENCE_ID,
      expectedEnvelope(ADMIN_ID),
    );
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      eligibleCount: 2,
      entryCount: 2,
      excludeAuthSub: ADMIN_SUB,
    });
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(storedRecord()).not.toHaveProperty("authCursor");
  });

  it("keeps transient audience create failures resumable and stops structured failures", async () => {
    seedRecord(ADMIN_ID);
    mockCreateAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast audience could not be staged right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockListUsersPage).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID);
    mockCreateAudience.mockRejectedValueOnce(serviceError("audience_limit", 429));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error: "The broadcast audience could not be created. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("stops and clears the record when the explicit audience is gone", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("not_found", 404));
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error: "The broadcast audience is no longer available. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockListUsersPage).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("keeps transient audience lookup failures resumable and stops structured ones with cleanup", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast audience lookup failed transiently. It remains resumable.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockGetAudience.mockRejectedValueOnce(serviceError("capability_scope", 403));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error:
        "The broadcast audience metadata could not be read. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("stops on non-explicit audience metadata and cleans up", async () => {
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
    expect(result).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error:
        "The broadcast audience metadata was invalid. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(mockSendAudience).not.toHaveBeenCalled();
  });
});

describe("advanceBroadcastAction keyset scanning, batches, seal, and send recovery", () => {
  it("scans a bounded 10-page keyset window, stores authCursor, and resumes from it", async () => {
    mockSettings.mockResolvedValue(settingsWith({ max_group_batch_recipients: 5 }));
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    for (let page = 0; page < 10; page += 1) {
      mockListUsersPage.mockResolvedValueOnce(
        identityPage(
          [makeIdentity({ sub: `sub-${String(page).padStart(4, "0")}` })],
          `cur-${page + 1}`,
        ),
      );
    }
    let totalEntries = 0;
    mockAddEntries.mockImplementation(async (_token, _max, _id, add) => {
      totalEntries += add.length;
      return { added: add.length, unchanged: 0, entryCount: totalEntries };
    });

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: true,
      progress: { advanced: true, entryCount: 10, eligibleCount: 10 },
      message: "Scanned 10 auth page(s); staged 10 recipient(s).",
    });
    expect(mockListUsersPage).toHaveBeenCalledTimes(10);
    expect(mockListUsersPage).toHaveBeenNthCalledWith(1, { limit: 5 });
    expect(mockListUsersPage).toHaveBeenNthCalledWith(10, { limit: 5, cursor: "cur-9" });
    expect(mockAddEntries).toHaveBeenCalledTimes(2);
    expect((mockAddEntries.mock.calls[0]?.[3] as string[])).toHaveLength(5);
    expect((mockAddEntries.mock.calls[1]?.[3] as string[])).toHaveLength(5);
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      authCursor: "cur-10",
      eligibleCount: 10,
      entryCount: 10,
    });

    mockListUsersPage.mockResolvedValueOnce(
      identityPage([makeIdentity({ sub: "sub-last" })]),
    );
    mockGetAudience.mockResolvedValueOnce(explicitAudience({ entryCount: 10 }));
    mockSeal.mockResolvedValueOnce(sealedAudience(11));
    mockSendAudience.mockResolvedValueOnce(sentConversation(11));

    const continued = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(continued).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      progress: { advanced: true, entryCount: 11, eligibleCount: 11 },
      message: "Broadcast sent to 11 recipient(s).",
    });
    expect(mockListUsersPage).toHaveBeenLastCalledWith({ limit: 5, cursor: "cur-10" });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
      eligibleCount: 11,
      entryCount: 11,
    });
    expect(storedRecord()).not.toHaveProperty("authCursor");
  });

  it("resets cursor and eligibleCount once on invalid_cursor, then continues from the top", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      authCursor: "stale-cursor",
      eligibleCount: 7,
    });
    mockListUsersPage
      .mockRejectedValueOnce(new AuthServiceError(400, "invalid_cursor"))
      .mockResolvedValueOnce(identityPage([makeIdentity({ sub: "sub-peer" })]));
    mockSeal.mockResolvedValueOnce(sealedAudience(1));
    mockSendAudience.mockResolvedValueOnce(sentConversation(1));

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toMatchObject({ success: true, status: "sent" });
    expect(mockListUsersPage).toHaveBeenNthCalledWith(1, {
      limit: 200,
      cursor: "stale-cursor",
    });
    expect(mockListUsersPage).toHaveBeenNthCalledWith(2, { limit: 200 });
    expect(storedRecord()).toMatchObject({
      status: "sent",
      eligibleCount: 1,
      entryCount: 1,
    });
    expect(storedRecord()).not.toHaveProperty("authCursor");
  });

  it("keeps the reset cursor state and stops scanning when invalid_cursor persists", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      authCursor: "stale-cursor",
      eligibleCount: 7,
    });
    mockListUsersPage
      .mockRejectedValueOnce(new AuthServiceError(400, "invalid_cursor"))
      .mockRejectedValueOnce(
        new AuthServiceError(400, "invalid_cursor", { code: "invalid_cursor" }),
      );
    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast could not scan users right now. Try again shortly.",
    });
    expect(mockListUsersPage).toHaveBeenCalledTimes(2);
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      eligibleCount: 0,
    });
    expect(storedRecord()).not.toHaveProperty("authCursor");
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
  });

  it("keeps transient auth scan failures resumable", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockRejectedValueOnce(new Error("auth down"));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast could not scan users right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(mockAddEntries).not.toHaveBeenCalled();
  });

  it("keeps transient batch failures resumable and stops structured ones with cleanup", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast could not stage recipients right now. Try again shortly.",
    });
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.eligibleCount).toBe(0);
    expect(storedRecord()).not.toHaveProperty("authCursor");
    expect(mockDeleteAudience).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("audience_limit", 429));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error: "The broadcast could not stage recipients. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockRejectedValueOnce(serviceError("capability_scope", 403));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const retained = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retained).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error:
        "The broadcast could not stage recipients. Start a new broadcast to send again. Pending audience cleanup will retry before the next broadcast.",
    });
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);
  });

  it("keeps transient seal failures resumable and stops structured seal failures with cleanup", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockResolvedValueOnce({ added: 1, unchanged: 0, entryCount: 1 });
    mockSeal.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast audience could not be sealed right now. Try again shortly.",
    });
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      eligibleCount: 1,
      entryCount: 1,
    });
    expect(storedRecord()).not.toHaveProperty("authCursor");
    expect(mockSendAudience).not.toHaveBeenCalled();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockResolvedValueOnce({ added: 1, unchanged: 0, entryCount: 1 });
    mockSeal.mockRejectedValueOnce(serviceError("capability_scope", 403));
    const structured = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(structured).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error:
        "The broadcast audience could not be sealed. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("finishes no_recipients, cleans up, and retains failed cleanup for the next sweep", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, excludeAuthSub: ADMIN_SUB });
    mockListUsersPage.mockResolvedValueOnce(
      identityPage([makeIdentity({ sub: ADMIN_SUB })]),
    );
    mockSeal.mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "no_recipients",
      continue: false,
      progress: { advanced: true, entryCount: 0, eligibleCount: 0 },
      message: "No eligible recipients were found; no message was sent.",
    });
    expect(mockAddEntries).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("no_recipients");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, excludeAuthSub: ADMIN_SUB });
    mockListUsersPage.mockResolvedValueOnce(identityPage([]));
    mockSeal.mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    const retained = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retained).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "no_recipients",
      continue: false,
      error:
        "No eligible recipients were found, but audience cleanup could not be completed. Start a new broadcast later to retry cleanup.",
    });
    expect(storedRecord()?.status).toBe("no_recipients");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    // The next broadcast sweeps the retained terminal audience before creating a new one.
    mockListUsersPage.mockReset();
    mockListUsersPage.mockResolvedValue(identityPage([]));
    await expect(
      startBroadcastAction(null, startForm({ broadcastId: START_ID })),
    ).rejects.toThrow(
      `REDIRECT:/admin/messages/broadcast?broadcast=${encodeURIComponent(START_ID)}`,
    );
    expect(mockDeleteAudience).toHaveBeenLastCalledWith(
      "session-token",
      BUDGET,
      AUDIENCE_ID,
    );
    expect(storedRecord()?.audienceId).toBeUndefined();
    expect(readBroadcastRecords(NOW)).toHaveLength(2);
  });

  it("skips scanning for a sealed audience and sends with transient retry", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      entryCount: 2,
      eligibleCount: 2,
    });
    mockGetAudience.mockResolvedValue(sealedAudience(2));
    mockSendAudience
      .mockRejectedValueOnce(serviceError("unavailable", 503))
      .mockResolvedValueOnce(sentConversation(2));

    const transient = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(transient).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "The broadcast message send failed transiently. It remains resumable.",
    });
    expect(mockListUsersPage).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(storedRecord()?.status).toBe("scanning");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    const retried = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(retried).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      progress: { advanced: true, entryCount: 2, eligibleCount: 2 },
      message: "Broadcast sent to 2 recipient(s).",
    });
    expect(mockListUsersPage).not.toHaveBeenCalled();
    expect(mockSeal).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "sent",
      messageId: MESSAGE_ID,
    });
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("reconciles a sent audience after idempotency conflict instead of resending", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      entryCount: 1,
      eligibleCount: 1,
    });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sentAudience(1));
    mockSendAudience.mockRejectedValueOnce(serviceError("idempotency_conflict", 409));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      progress: { advanced: true, entryCount: 1, eligibleCount: 1 },
      message: "Broadcast already sent to 1 recipient(s).",
    });
    expect(mockSendAudience).toHaveBeenCalledTimes(1);
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      entryCount: 1,
      eligibleCount: 1,
    });
    mockGetAudience
      .mockReset()
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sentAudience(1, null));
    mockSendAudience.mockRejectedValueOnce(serviceError("idempotency_conflict", 409));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      message: "This broadcast was already sent; its message is no longer available.",
    });
    expect(storedRecord()?.status).toBe("sent");
    expect(storedRecord()?.messageId).toBeUndefined();
  });

  it("stops with cleanup for structured send failures and reconciles zero-recipient or missing audiences", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1, eligibleCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sealedAudience(1));
    mockSendAudience.mockRejectedValueOnce(serviceError("idempotency_expired", 410));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error: `${IDEMPOTENCY_EXPIRED_MESSAGE} Start a new broadcast to send again.`,
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    mockGetAudience.mockReset();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1, eligibleCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockRejectedValueOnce(serviceError("not_found", 404));
    mockSendAudience.mockRejectedValueOnce(serviceError("invalid_state", 409));
    const missing = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(missing).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "stopped",
      continue: false,
      error:
        "The broadcast audience is no longer available. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("stopped");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    mockGetAudience.mockReset();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID, entryCount: 1, eligibleCount: 1 });
    mockGetAudience
      .mockResolvedValueOnce(sealedAudience(1))
      .mockResolvedValueOnce(sealedAudience(0, { entryCount: 0 }));
    mockSendAudience.mockRejectedValueOnce(serviceError("no_recipients", 400));
    expect(await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "no_recipients",
      continue: false,
      progress: { advanced: true, entryCount: 1, eligibleCount: 1 },
      message: "No eligible recipients were found; no message was sent.",
    });
    expect(storedRecord()?.status).toBe("no_recipients");
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("aborts stale updates when the stored record changes concurrently", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockListUsersPage.mockResolvedValueOnce(identityPage(users(1)));
    mockAddEntries.mockImplementationOnce(async (_token, _max, _id, add) => {
      const current = storedRecord()!;
      saveBroadcastRecord({ ...current, revision: current.revision + 5, entryCount: 99 });
      return { added: add.length, unchanged: 0, entryCount: add.length };
    });

    const result = await advanceBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
    expect(result).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "This broadcast changed in another session. Reload and try again.",
    });
    expect(storedRecord()).toMatchObject({ entryCount: 99, status: "scanning" });
    expect(storedRecord()?.eligibleCount).toBe(0);
    expect(mockSeal).not.toHaveBeenCalled();
    expect(mockSendAudience).not.toHaveBeenCalled();
  });
});

describe("abandonBroadcastAction", () => {
  it("requires admin and session, and rejects invalid or missing ids", async () => {
    mockIsAdmin.mockResolvedValueOnce(false);
    expect(await abandonBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    mockUser.mockResolvedValueOnce(null);
    expect(await abandonBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    mockToken.mockResolvedValueOnce(null);
    expect(await abandonBroadcastAction(null, startForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: "bad" }))).toEqual({
      success: false,
      error: "Start a new broadcast to continue.",
    });
    const missing = "55555555-5555-4555-8555-555555555555";
    expect(await abandonBroadcastAction(null, formData({ broadcastId: missing }))).toEqual({
      success: false,
      broadcastId: missing,
      continue: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    });
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("refuses terminal records and non-owner records without touching storage or services", async () => {
    for (const status of ["sent", "no_recipients", "stopped", "abandoned"] as const) {
      config.clear();
      seedRecord(ADMIN_ID, { status });
      const terminal = await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }));
      expect(terminal.success).toBe(false);
      expect(terminal.status).toBe(status);
      expect(terminal.error).toEqual(expect.any(String));
      expect(mockDeleteAudience).not.toHaveBeenCalled();
    }

    config.clear();
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "Only the admin who started this broadcast can abandon it.",
    });
    expect(mockDeleteAudience).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({
      status: "scanning",
      audienceId: AUDIENCE_ID,
      excludeAuthSub: "sub-other-admin",
    });
  });

  it("abandons records without an audience id without remote calls", async () => {
    seedRecord(ADMIN_ID);
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "abandoned",
      continue: false,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(mockGetAudience).not.toHaveBeenCalled();
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });

  it("deletes an open audience and clears the reference on success or not_found", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "abandoned",
      continue: false,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(mockDeleteAudience).toHaveBeenCalledWith("session-token", BUDGET, AUDIENCE_ID);
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBeUndefined();

    config.clear();
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockDeleteAudience.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "abandoned",
      continue: false,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("reconciles a concurrent send discovered through invalid_state", async () => {
    seedRecord(ADMIN_ID, {
      audienceId: AUDIENCE_ID,
      entryCount: 2,
      eligibleCount: 2,
    });
    mockDeleteAudience.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGetAudience.mockResolvedValueOnce(sentAudience(2));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "sent",
      continue: false,
      error: "This broadcast was sent concurrently before it could be abandoned.",
    });
    expect(storedRecord()).toMatchObject({ status: "sent", messageId: MESSAGE_ID });
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("retains transient cleanup failures and sweeps them before the next broadcast", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockDeleteAudience.mockRejectedValueOnce(serviceError("unavailable", 503));
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: true,
      broadcastId: ADMIN_ID,
      status: "abandoned",
      continue: false,
      message:
        "Broadcast abandoned. Pending audience cleanup will retry before the next broadcast.",
    });
    expect(storedRecord()?.status).toBe("abandoned");
    expect(storedRecord()?.audienceId).toBe(AUDIENCE_ID);

    await expect(
      startBroadcastAction(null, startForm({ broadcastId: START_ID })),
    ).rejects.toThrow(
      `REDIRECT:/admin/messages/broadcast?broadcast=${encodeURIComponent(START_ID)}`,
    );
    expect(mockDeleteAudience).toHaveBeenLastCalledWith(
      "session-token",
      BUDGET,
      AUDIENCE_ID,
    );
    expect(storedRecord()?.audienceId).toBeUndefined();
  });

  it("returns a changed-in-another-session result when the record mutates during cleanup setup", async () => {
    seedRecord(ADMIN_ID, { audienceId: AUDIENCE_ID });
    mockSettings.mockImplementationOnce(async () => {
      const current = storedRecord()!;
      saveBroadcastRecord({ ...current, revision: current.revision + 1 });
      return settingsWith();
    });
    expect(await abandonBroadcastAction(null, formData({ broadcastId: ADMIN_ID }))).toEqual({
      success: false,
      broadcastId: ADMIN_ID,
      status: "scanning",
      continue: false,
      error: "This broadcast changed in another session. Reload and try again.",
    });
    expect(mockDeleteAudience).not.toHaveBeenCalled();
  });
});
