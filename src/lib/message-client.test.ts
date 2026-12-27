import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth-client")>();
  return { ...actual, mintCapability: vi.fn() };
});

import { AuthServiceError, mintCapability } from "./auth-client";
import { buildPlaintextEnvelope } from "./message-crypto-protocol";
import {
  MESSAGE_GC_TIMEOUT_MS,
  MESSAGE_MUTATION_TIMEOUT_MS,
  MESSAGE_READ_TIMEOUT_MS,
  MessageServiceError,
  addAudienceEntries,
  batchGroupMembers,
  confirmAddress,
  createAudience,
  createDirectGroup,
  createGroup,
  createThread,
  deleteAddress,
  deleteAudience,
  deleteGroup,
  deleteInboxItem,
  getAddress,
  getAudience,
  getGroup,
  getInboxItem,
  getMessageSettings,
  getMessageStats,
  getOutboxItem,
  getPreferences,
  getThread,
  isAddressState,
  isConversationResult,
  isFanoutRetryResult,
  isGroupList,
  isGroupMessagesList,
  isGroupRef,
  isInboxList,
  isMessage,
  isMessageGroup,
  isMessageSettings,
  isMessageStats,
  isMessageListItem,
  isNotificationPreferences,
  isOutboxDetail,
  isOutboxList,
  isPreferencesResult,
  isThread,
  isThreadMessagesList,
  listFanoutJobs,
  listGroupMembers,
  listGroupMessages,
  listGroups,
  listInbox,
  listOutbox,
  listThreadMessages,
  listThreadParticipants,
  logMessageFailure,
  normalizeAuthError,
  patchGroup,
  putAddress,
  putPreferences,
  retryOutboxFanout,
  runMessageGc,
  sealAudience,
  sendAudienceMessage,
  sendGroupMessage,
  sendThreadReply,
  updateGroupMemberRole,
  updateInboxState,
  updateMessageSettings,
  acknowledgeModerationWarning,
  banUserFromMessaging,
  createModerationWarning,
  getModerationDirectory,
  getModerationLexicon,
  getModerationStatus,
  getModerationSummaries,
  getModerationUser,
  isModerationAdminBan,
  isModerationAdminWarning,
  isModerationDirectoryPage,
  isModerationDirectoryUser,
  isModerationEventsList,
  isModerationLexicon,
  isModerationStatus,
  isModerationSummaries,
  isModerationUserDetail,
  isModerationWarningSummary,
  listModerationEvents,
  replaceModerationLexicon,
  revokeModerationWarning,
  unbanUserFromMessaging,
} from "./message-client";

const fetchMock = vi.fn();
const mockMint = vi.mocked(mintCapability);

const capability = {
  token: "cap-token",
  jti: "jti-1",
  expiresAt: 1_900_000_000,
  purpose: "message_box",
  audience: "message",
  sub: "user:sub-sender",
};

const contentEnvelope = buildPlaintextEnvelope({
  kind: "demo_note",
  subject: "Hello",
  body: "Body text",
});

const message = {
  id: "11111111-1111-4111-8111-111111111111",
  sourceApp: "app",
  senderPrincipal: "user:sub-sender",
  senderAuthSub: "sub-sender",
  senderKind: "user" as const,
  contentProtection: "plaintext" as const,
  contentEnvelope,
  idempotencyKey: "key-12345678",
  createdAt: 1_700_000_000,
};

const delivery = {
  id: "22222222-2222-4222-8222-222222222222",
  messageId: message.id,
  recipientAuthSub: "sub-recipient",
  state: "unread" as const,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const group = {
  id: "33333333-3333-4333-8333-333333333333",
  label: "direct",
  kind: "direct" as const,
  displayName: "Direct conversation",
  contentProtection: "plaintext" as const,
  postPolicy: "members" as const,
  memberVisibility: "members" as const,
  memberLimit: 2,
  memberCount: 2,
  membershipVersion: 1,
  role: "owner" as const,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const thread = {
  id: "44444444-4444-4444-8444-444444444444",
  groupId: group.id,
  label: "general",
  rootMessageId: message.id,
  contentProtection: "plaintext" as const,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const preferences = {
  direct: true,
  group: false,
  thread: true,
  mutedDirect: ["sub-a"],
  mutedGroup: [],
  mutedThread: ["sub-b"],
};

const stats = {
  uptimeSeconds: 42,
  counters: { requests: 10, rateLimited: 2 },
  storage: {
    messages: 3,
    deliveries: 4,
    unread: 1,
    read: 2,
    archived: 1,
    softDeleted: 0,
    addresses: 1,
    tombstones: 0,
    preferences: 2,
  },
  emailJobs: { pending: 0, sending: 0, sent: 4, failed: 1, skipped: 2 },
};

const settings = {
  settings: { max_group_members: 20 },
  definitions: [
    {
      key: "max_group_members",
      label: "Max group members",
      default: 20,
      min: 1,
      max: 1_000_000,
    },
  ],
};

const gcResult = {
  deliveriesPurged: 1,
  messagesPurged: 1,
  emailJobsPurged: 2,
  audiencesPurged: 0,
  tombstonesCreated: 1,
  tombstonesPurged: 0,
  verificationHashesCleared: 0,
  moderationWarningsPurged: 0,
  moderationEventsPurged: 0,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  process.env.MESSAGE_SERVICE_URL = "http://message.test:8084";
  process.env.MESSAGE_API_TOKEN = "admin-secret-token";
  mockMint.mockResolvedValue(capability);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.MESSAGE_SERVICE_URL;
  delete process.env.MESSAGE_API_TOKEN;
  vi.restoreAllMocks();
});

describe("configuration and guards", () => {
  it("requires the service URL before user/admin requests and validates shapes", async () => {
    delete process.env.MESSAGE_SERVICE_URL;
    await expect(listInbox("session", { state: "active", limit: 5 })).rejects.toMatchObject({
      source: "config",
      code: "not_configured",
    });
    await expect(getMessageStats()).rejects.toMatchObject({
      source: "config",
      code: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates message, inbox/outbox, preference, group/thread, and admin wire shapes", () => {
    expect(isMessage(message)).toBe(true);
    expect(isMessage({ ...message, kind: "unexpected" })).toBe(false);
    expect(isMessage({ ...message, contentEnvelope: undefined, contentProtection: "e2ee" })).toBe(
      true,
    );
    expect(isMessage({ ...message, contentEnvelope: "not-an-envelope" })).toBe(false);
    expect(isMessage({ ...message, contentProtection: "managed" })).toBe(false);
    expect(isInboxList({ items: [{ delivery, message }] })).toBe(true);
    expect(isOutboxList({ items: [message], nextCursor: "next" })).toBe(true);
    expect(isOutboxList({ items: [{ ...message, body: "old" }] })).toBe(false);

    const detail = {
      message,
      deliveries: [delivery],
      group: {
        id: group.id,
        label: "direct",
        kind: "direct",
        displayName: "Direct conversation",
        contentProtection: "plaintext",
        postPolicy: "members",
        memberVisibility: "members",
      },
      thread: { id: thread.id, label: "general", rootMessageId: message.id, replyCount: 2 },
      fanout: {
        state: "failed",
        audienceKind: "explicit",
        recipientLimit: 10,
        targetCount: 2,
        deliveredCount: 1,
        attempts: 1,
        lastError: "failed",
      },
      recipientLimit: 1,
      deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
      deliveriesHasMore: false,
      nextDeliveriesCursor: "dn",
    };
    expect(isOutboxDetail(detail)).toBe(true);
    expect(isOutboxDetail({ ...detail, emailJobs: [] })).toBe(false);
    expect(isOutboxDetail({ ...detail, deliverySummary: { ...detail.deliverySummary, total: 1.5 } })).toBe(
      false,
    );
    expect(isOutboxDetail({ ...detail, group: { id: "g1" } })).toBe(false);
    expect(isAddressState({ address: "a@example.test", verified: true })).toBe(true);
    expect(isAddressState({ address: null, verified: false })).toBe(true);
    expect(isAddressState({ address: null, verified: false, extra: true })).toBe(false);
    expect(isNotificationPreferences(preferences)).toBe(true);
    expect(isNotificationPreferences({ ...preferences, extra: true })).toBe(false);
    expect(isPreferencesResult({ success: true, preferences })).toBe(true);
    expect(isPreferencesResult({ success: true, preferences, extra: true })).toBe(false);
    expect(
      isPreferencesResult({ success: true, preferences: { ...preferences, mutedDirect: [1] } }),
    ).toBe(false);
    expect(isMessageStats(stats)).toBe(true);
    expect(isMessageStats({ ...stats, emailJobs: { pending: 0 } })).toBe(false);
    expect(isMessageSettings(settings)).toBe(true);
    expect(isMessageSettings({ ...settings, settings: { max_group_members: 1.5 } })).toBe(false);

    expect(isMessageGroup(group)).toBe(true);
    expect(isMessageGroup({ ...group, displayName: "" })).toBe(false);
    expect(isMessageGroup({ ...group, extra: true })).toBe(false);
    expect(
      isGroupRef({
        id: group.id,
        label: group.label,
        kind: group.kind,
        displayName: group.displayName,
        contentProtection: "plaintext",
        postPolicy: "members",
        memberVisibility: "members",
      }),
    ).toBe(true);
    expect(isGroupList({ groups: [group] })).toBe(true);
    expect(isThread(thread)).toBe(true);
    expect(isThread({ ...thread, rootMessageId: undefined })).toBe(false);
    expect(
      isMessageListItem({
        message,
        delivery: { id: delivery.id, state: "unread", createdAt: 1, updatedAt: 1 },
        thread: { id: thread.id, rootMessageId: message.id, contentProtection: "plaintext" },
      }),
    ).toBe(true);
    expect(isGroupMessagesList({ messages: [{ message }] })).toBe(true);
    expect(isThreadMessagesList({ messages: [{ message }] })).toBe(true);
    expect(
      isConversationResult({
        message,
        fanout: {
          state: "pending",
          audienceKind: "group",
          recipientLimit: 10,
          targetCount: 2,
          deliveredCount: 0,
          attempts: 0,
        },
        idempotentReplay: false,
      }),
    ).toBe(true);
    expect(isFanoutRetryResult({ success: true, job: { messageId: message.id } })).toBe(false);
  });
});

describe("user mailbox, address, and preferences helpers", () => {
  it("lists inbox/outbox metadata and fetches content only when requested", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ items: [{ delivery, message }] }))
      .mockResolvedValueOnce(jsonResponse({ items: [message], nextCursor: "next" }));
    await listInbox("session", {
      state: "archived",
      limit: 20,
      cursor: "abc",
      includeContent: true,
    });
    await listOutbox("session", { limit: 10, includeContent: false });
    expect(mockMint).toHaveBeenNthCalledWith(
      1,
      "session",
      "message_box",
      { box: "inbox" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url1).toBe(
      "http://message.test:8084/message/api/v1/inbox?state=archived&limit=20&includeContent=true&cursor=abc",
    );
    expect(init1.headers).toMatchObject({ authorization: "Capability cap-token" });
    const [url2] = fetchMock.mock.calls[1] as [string];
    expect(url2).toBe(
      "http://message.test:8084/message/api/v1/outbox?limit=10&includeContent=false",
    );
  });

  it("reads details, updates/deletes inbox, and retries only the sender outbox fanout", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ delivery, message }))
      .mockResolvedValueOnce(
        jsonResponse({ message, deliveries: [delivery], recipientLimit: 1, deliveriesHasMore: false }),
      )
      .mockResolvedValueOnce(jsonResponse({ delivery: { ...delivery, state: "read" } }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          job: {
            messageId: message.id,
            audienceKind: "explicit",
            state: "pending",
            targetCount: 0,
            deliveredCount: 0,
            attempts: 0,
            createdAt: 1,
            updatedAt: 1,
          },
        }),
      );
    await getInboxItem("session", "d/1");
    await getOutboxItem("session", "m 1", { deliveriesCursor: "dc", deliveriesLimit: 5 });
    await updateInboxState("session", delivery.id, "read");
    await deleteInboxItem("session", delivery.id);
    await retryOutboxFanout("session", message.id);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/inbox/d%2F1",
    );
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/outbox/m%201?deliveriesLimit=5&deliveriesCursor=dc",
    );
    const [retryUrl, retryInit] = fetchMock.mock.calls[4] as [string, RequestInit];
    expect(retryUrl).toBe(
      "http://message.test:8084/message/api/v1/outbox/11111111-1111-4111-8111-111111111111/fanout/retry",
    );
    expect(retryInit.method).toBe("POST");
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_box",
      { box: "outbox" },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
  });

  it("reads and mutates notification address and preferences with message_notifications", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ address: "a@example.test", verified: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true, preferences }))
      .mockResolvedValueOnce(jsonResponse({ success: true, preferences }));
    await expect(getAddress("session")).resolves.toEqual({
      address: "a@example.test",
      verified: true,
    });
    await putAddress("session", {
      address: "a@example.test",
      verificationUrl: "https://app.example.test/messages/settings/confirm",
    });
    await confirmAddress("session", "confirm-token");
    await deleteAddress("session");
    await putPreferences("session", preferences);
    await getPreferences("session");
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/addresses/confirm",
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/preferences",
      "http://message.test:8084/message/api/v1/preferences",
    ]);
    expect(calls.map(([, init]) => init.method)).toEqual(["GET", "PUT", "POST", "DELETE", "PUT", "GET"]);
    expect(JSON.parse(String(calls[4]![1].body))).toEqual(preferences);
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_notifications",
      { action: "manage" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_notifications",
      { action: "manage" },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    await expect(
      putPreferences("session", { ...preferences, direct: "yes" as unknown as boolean }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("groups, direct starts, messages, and threads", () => {
  it("lists/reads/manages groups and creates direct groups with bounded capabilities", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ groups: [group], nextCursor: "gc" }))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ group, created: true }))
      .mockResolvedValueOnce(jsonResponse({ group, created: true }))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ members: [] }))
      .mockResolvedValueOnce(jsonResponse({ added: 1, removed: 0, unchanged: 0, memberCount: 2, membershipVersion: 2 }))
      .mockResolvedValueOnce(jsonResponse({ member: { authSub: "sub-a", role: "owner", addedAt: 1 } }));
    await listGroups("session", { scope: "member", limit: 10, cursor: "c", includeDeleted: true });
    await getGroup("session", "member", group.id);
    await createGroup("session", { scope: "owned", maxMembers: 20 }, {
      label: "general",
      kind: "room",
      displayName: "General",
      contentProtection: "plaintext",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 20,
    });
    await createDirectGroup("session", 50, {
      recipients: ["sub-a"],
      displayName: "Direct conversation",
      contentProtection: "plaintext",
    });
    await patchGroup("session", { scope: "owned", maxMembers: 20 }, group.id, { displayName: "New" });
    await deleteGroup("session", { scope: "owned", maxMembers: 20 }, group.id);
    await listGroupMembers("session", "member", group.id, { limit: 5 });
    await batchGroupMembers("session", { scope: "owned", maxMembers: 20 }, group.id, {
      add: ["sub-a"],
      remove: ["sub-b"],
    });
    await updateGroupMemberRole("session", { scope: "owned", maxMembers: 20 }, group.id, "sub-a", "owner");
    expect((fetchMock.mock.calls[0] as [string])[0]).toContain(
      "/message/api/v1/groups?limit=10&cursor=c&includeDeleted=true",
    );
    expect((fetchMock.mock.calls[3] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/direct-groups",
    );
    expect((fetchMock.mock.calls[2] as [string, RequestInit])[1].method).toBe("POST");
    expect((fetchMock.mock.calls[4] as [string, RequestInit])[1].method).toBe("PATCH");
    expect((fetchMock.mock.calls[5] as [string, RequestInit])[1].method).toBe("DELETE");
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_group_manage",
      { scope: "owned", max_members: 20 },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_send",
      { max_recipients: 50 },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_box",
      { box: "none", group_scope: "member" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
  });

  it("sends group messages, creates threads with rootMessageId, and replies flat", async () => {
    const conversation = {
      message: { ...message, groupId: group.id },
      thread,
      fanout: {
        state: "pending",
        audienceKind: "group",
        groupId: group.id,
        membershipVersion: 1,
        recipientLimit: 20,
        targetCount: 1,
        deliveredCount: 0,
        attempts: 0,
      },
      idempotentReplay: false,
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(conversation))
      .mockResolvedValueOnce(jsonResponse(conversation))
      .mockResolvedValueOnce(jsonResponse(conversation))
      .mockResolvedValueOnce(jsonResponse({ messages: [{ message }] }))
      .mockResolvedValueOnce(jsonResponse({ thread }))
      .mockResolvedValueOnce(jsonResponse({ messages: [{ message }] }))
      .mockResolvedValueOnce(jsonResponse({ participants: [{ authSub: "sub-a", addedAt: 1 }] }));
    const input = {
      idempotencyKey: "key-12345678",
      contentProtection: "plaintext" as const,
      contentEnvelope,
      moderationText: "Hello\nBody text",
      senderDisplayName: "Viewer",
    };
    await sendGroupMessage("session", 20, group.id, input);
    await createThread("session", 20, {
      ...input,
      rootMessageId: message.id,
      label: "general",
    });
    await sendThreadReply("session", 20, thread.id, {
      ...input,
      replyToMessageId: message.id,
    });
    await listGroupMessages("session", "member", group.id, { limit: 10, includeContent: true });
    await getThread("session", "member", thread.id);
    await listThreadMessages("session", "member", thread.id, { limit: 10, includeContent: true });
    await listThreadParticipants("session", "member", thread.id, { limit: 10 });
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      idempotencyKey: input.idempotencyKey,
      contentProtection: "plaintext",
      contentEnvelope,
      moderationText: "Hello\nBody text",
      senderDisplayName: "Viewer",
    });
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).toMatchObject({
      rootMessageId: message.id,
      label: "general",
    });
    expect(JSON.parse(String((fetchMock.mock.calls[2] as [string, RequestInit])[1].body))).toMatchObject({
      replyToMessageId: message.id,
    });
    expect((fetchMock.mock.calls[4] as [string])[0]).toBe(
      `http://message.test:8084/message/api/v1/threads/${thread.id}`,
    );
  });

  it("requires bounded moderationText for app-readable sends", async () => {
    const base = {
      idempotencyKey: "key-12345678",
      contentProtection: "plaintext" as const,
      contentEnvelope,
    };
    for (const input of [base, { ...base, moderationText: "a".repeat(65_537) }]) {
      await expect(sendGroupMessage("session", 2, group.id, input)).rejects.toMatchObject({
        code: "invalid_request",
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("audience and admin helpers", () => {
  it("handles staged audiences with full send budget and validates responses", async () => {
    const audience = {
      id: "aud-1",
      kind: "explicit" as const,
      state: "collecting" as const,
      entryCount: 0,
      createdAt: 1_700_000_000,
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ audience, created: true }))
      .mockResolvedValueOnce(jsonResponse(audience))
      .mockResolvedValueOnce(jsonResponse({ added: 1, unchanged: 0, entryCount: 1 }))
      .mockResolvedValueOnce(jsonResponse({ ...audience, state: "sealed", targetCount: 1 }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(
        jsonResponse({
          message,
          fanout: {
            state: "pending",
            audienceKind: "explicit",
            recipientLimit: 100,
            targetCount: 1,
            deliveredCount: 0,
            attempts: 0,
          },
          idempotentReplay: false,
        }),
      );
    await createAudience("session", 100, { clientKey: "broadcast:b1" });
    await getAudience("session", 100, audience.id);
    await addAudienceEntries("session", 100, audience.id, ["sub-a"]);
    await sealAudience("session", 100, audience.id);
    await deleteAudience("session", 100, audience.id);
    await sendAudienceMessage("session", 100, audience.id, {
      idempotencyKey: "key-12345678",
      contentProtection: "plaintext",
      contentEnvelope,
      moderationText: "Hello\nBody text",
    });
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/audiences",
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_send",
      { max_recipients: 100 },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      clientKey: "broadcast:b1",
    });
  });

  it("uses the service bearer token for admin stats/settings/fanout/gc", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(stats))
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(jsonResponse({ settings: { max_group_members: 30 } }))
      .mockResolvedValueOnce(jsonResponse({ jobs: [], nextCursor: "next" }))
      .mockResolvedValueOnce(jsonResponse({ result: gcResult }));
    await expect(getMessageStats()).resolves.toEqual(stats);
    await expect(getMessageSettings()).resolves.toEqual(settings);
    await updateMessageSettings({ max_group_members: 30 });
    await listFanoutJobs({ limit: 5, state: "failed", cursor: "c" });
    await expect(runMessageGc()).resolves.toEqual(gcResult);
    const authHeaders = fetchMock.mock.calls.map(
      ([, init]) => (init as RequestInit).headers as Record<string, string>,
    );
    for (const headers of authHeaders) {
      expect(headers.authorization).toBe("Bearer admin-secret-token");
    }
    expect((fetchMock.mock.calls[3] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/admin/fanout?limit=5&state=failed&cursor=c",
    );
    expect((fetchMock.mock.calls[4] as [string, RequestInit])[1].method).toBe("POST");
    expect(MESSAGE_GC_TIMEOUT_MS).toBe(12_000);
  });
});

describe("errors and logging", () => {
  it("normalizes auth errors by operation", () => {
    expect(normalizeAuthError(new AuthServiceError(401, "unauthorized"), "mint")).toMatchObject({
      source: "auth",
      status: 401,
      code: "session_invalid",
    });
    expect(normalizeAuthError(new AuthServiceError(400, "bad"), "mint")).toMatchObject({
      code: "auth_contract_error",
    });
    expect(normalizeAuthError(new AuthServiceError(404, "missing"), "lookup")).toMatchObject({
      code: "not_found",
    });
    expect(normalizeAuthError(new AuthServiceError(400, "name_too_long"), "profile")).toMatchObject({
      code: "name_too_long",
    });
    expect(normalizeAuthError(new Error("network"), "mint")).toMatchObject({
      code: "auth_unavailable",
      status: 0,
    });
  });

  it("maps HTTP codes, Retry-After, transient failures, and invalid JSON responses", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "fanout_backlog_full" }), {
        status: 429,
        headers: { "retry-after": "12" },
      }),
    );
    await expect(listInbox("session", { state: "active", limit: 1 })).rejects.toMatchObject({
      source: "message",
      status: 429,
      code: "fanout_backlog_full",
      retryAfterSeconds: 12,
    });
    fetchMock.mockResolvedValueOnce(new Response("not-json", { status: 200 }));
    await expect(listInbox("session", { state: "active", limit: 1 })).rejects.toMatchObject({
      code: "invalid_response",
    });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    await expect(listInbox("session", { state: "active", limit: 1 })).rejects.toMatchObject({
      code: "timeout",
      timedOut: true,
    });
  });

  it("keeps parsed 503 shared-capacity errors without a retry delay", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "fanout_capacity_exhausted" }), {
        status: 503,
      }),
    );
    const failure = listInbox("session", { state: "active", limit: 1 });
    await expect(failure).rejects.toMatchObject({
      source: "message",
      status: 503,
      code: "fanout_capacity_exhausted",
    });
    await expect(failure).rejects.not.toHaveProperty("retryAfterSeconds");
  });

  it("maps timeout and transport GC failures to gc_partial", async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
    await expect(runMessageGc()).rejects.toMatchObject({ code: "gc_partial", timedOut: true });
    fetchMock.mockRejectedValueOnce(new Error("connection reset"));
    await expect(runMessageGc()).rejects.toMatchObject({ code: "gc_partial", timedOut: false });
  });

  it("logs sanitized metadata only", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logMessageFailure("send", new MessageServiceError({ source: "message", status: 500, code: "unavailable" }));
    expect(warn).toHaveBeenCalledWith(
      "[server] send failed: source=message status=500 code=unavailable",
    );
    logMessageFailure("send", new Error("secret body"));
    expect(warn).toHaveBeenLastCalledWith("[server] send failed: Error");
  });
});

describe("moderation helpers", () => {
  const adminBan = {
    bannedUntil: 1_700_086_400,
    reason: "Repeated spam",
    issuedBy: "admin:admin-sub",
    issuedAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
  };
  const adminWarning = {
    id: "warning-1",
    reason: "Content violates the messaging policy.",
    issuedBy: "admin:admin-sub",
    createdAt: 1_700_000_000,
    acknowledgedAt: 1_700_000_100,
  };
  const userDetail = {
    authSub: "sub-recipient",
    activeBan: adminBan,
    warningSummary: { active: 1, acknowledged: 1, revoked: 0, total: 2 },
    warnings: [adminWarning],
  };
  const summaries = {
    users: [
      {
        authSub: "sub-recipient",
        activeBan: adminBan,
        unacknowledgedWarnings: 1,
        totalWarnings: 2,
      },
    ],
  };
  const lexicon = {
    revision: 3,
    updatedAt: 1_700_000_000,
    terms: ["badword", "rude"],
  };
  const directoryUser = {
    authSub: "sub-recipient",
    activeBan: adminBan,
    unacknowledgedWarnings: 1,
    totalWarnings: 2,
    lastWarningAt: 1_700_000_000,
    lastBannedAt: 1_700_000_000,
  };
  const directoryPage = {
    users: [directoryUser],
    total: 1,
    limit: 20,
    offset: 0,
  };

  it("reads self moderation status and acknowledges warnings with route-scoped capabilities", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          activeBan: { bannedUntil: 1_700_086_400, reason: "Repeated spam" },
          warnings: [
            {
              id: "warning-1",
              reason: "Content violates the messaging policy.",
              createdAt: 1_700_000_000,
            },
          ],
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ activeBan: null, warnings: [] }));

    await expect(getModerationStatus("session")).resolves.toEqual({
      activeBan: { bannedUntil: 1_700_086_400, reason: "Repeated spam" },
      warnings: [
        {
          id: "warning-1",
          reason: "Content violates the messaging policy.",
          createdAt: 1_700_000_000,
        },
      ],
    });
    await expect(acknowledgeModerationWarning("session", "warning/1")).resolves.toEqual({
      success: true,
    });
    await expect(getModerationStatus("session")).resolves.toEqual({
      activeBan: null,
      warnings: [],
    });

    expect(mockMint).toHaveBeenNthCalledWith(
      1,
      "session",
      "message_moderation",
      { action: "status" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenNthCalledWith(
      2,
      "session",
      "message_moderation",
      { action: "acknowledge" },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenNthCalledWith(
      3,
      "session",
      "message_moderation",
      { action: "status" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    const [statusUrl, statusInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(statusUrl).toBe("http://message.test:8084/message/api/v1/moderation/status");
    expect(statusInit.headers).toMatchObject({ authorization: "Capability cap-token" });
    const [ackUrl, ackInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(ackUrl).toBe(
      "http://message.test:8084/message/api/v1/moderation/warnings/warning%2F1/acknowledge",
    );
    expect(ackInit.method).toBe("POST");
    expect(ackInit.body).toBeUndefined();
  });

  it("rejects blank warning ids before minting and guards moderation wire shapes", async () => {
    await expect(acknowledgeModerationWarning("session", "")).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(mockMint).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    expect(
      isModerationStatus({
        activeBan: { bannedUntil: 10, reason: "r" },
        warnings: [{ id: "w", reason: "r", createdAt: 1 }],
      }),
    ).toBe(true);
    expect(isModerationStatus({ activeBan: null, warnings: [] })).toBe(true);
    expect(isModerationStatus({ activeBan: { bannedUntil: 10 }, warnings: [], extra: 1 })).toBe(
      false,
    );
    expect(
      isModerationStatus({ activeBan: null, warnings: [{ id: "w", reason: "r", createdAt: 1.5 }] }),
    ).toBe(false);
    expect(isModerationLexicon(lexicon)).toBe(true);
    expect(isModerationLexicon({ ...lexicon, revision: 0 })).toBe(false);
    expect(isModerationLexicon({ ...lexicon, terms: [{ term: "x" }] })).toBe(false);
    expect(isModerationLexicon({ ...lexicon, terms: ["ok", 2] })).toBe(false);
    expect(isModerationAdminBan(adminBan)).toBe(true);
    expect(isModerationAdminBan({ ...adminBan, reason: 2 })).toBe(false);
    expect(isModerationAdminWarning(adminWarning)).toBe(true);
    expect(isModerationAdminWarning({ ...adminWarning, source: "sensitive_word" })).toBe(false);
    expect(isModerationAdminWarning({ ...adminWarning, matchedTerm: "badword" })).toBe(false);
    expect(isModerationAdminWarning({ ...adminWarning, messageId: message.id })).toBe(false);
    expect(isModerationAdminWarning({ ...adminWarning, acknowledgedAt: 1.5 })).toBe(false);
    expect(isModerationWarningSummary(userDetail.warningSummary)).toBe(true);
    expect(isModerationUserDetail(userDetail)).toBe(true);
    expect(isModerationUserDetail({ ...userDetail, warnings: [{ extra: true }] })).toBe(false);
    expect(isModerationSummaries(summaries)).toBe(true);
    expect(
      isModerationSummaries({ users: [{ ...summaries.users[0], unacknowledgedWarnings: 1.5 }] }),
    ).toBe(false);
    expect(isModerationDirectoryUser(directoryUser)).toBe(true);
    expect(isModerationDirectoryUser({ ...directoryUser, lastWarningAt: null })).toBe(true);
    expect(isModerationDirectoryUser({ ...directoryUser, lastWarningAt: undefined })).toBe(false);
    expect(isModerationDirectoryUser({ ...directoryUser, extra: true })).toBe(false);
    expect(isModerationDirectoryPage(directoryPage)).toBe(true);
    expect(isModerationDirectoryPage({ ...directoryPage, users: [{ extra: true }] })).toBe(false);
    expect(isModerationDirectoryPage({ ...directoryPage, total: 1.5 })).toBe(false);
    expect(
      isModerationEventsList({
        events: [
          {
            seq: 1,
            kind: "ban_issued",
            authSub: "sub-recipient",
            actor: "admin:admin-sub",
            detail: "durationSeconds=3600",
            createdAt: 1_700_000_000,
          },
        ],
        nextCursor: "next",
      }),
    ).toBe(true);
    expect(
      isModerationEventsList({ events: [{ seq: 1, kind: "unknown", actor: "a", createdAt: 1 }] }),
    ).toBe(false);
  });

  it("calls admin moderation endpoints with service auth and strict bodies", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(lexicon))
      .mockResolvedValueOnce(jsonResponse(lexicon))
      .mockResolvedValueOnce(jsonResponse(userDetail))
      .mockResolvedValueOnce(jsonResponse(summaries))
      .mockResolvedValueOnce(jsonResponse({ warning: adminWarning }))
      .mockResolvedValueOnce(jsonResponse({ warning: adminWarning }))
      .mockResolvedValueOnce(jsonResponse({ ban: adminBan }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(
        jsonResponse({
          events: [
            {
              seq: 1,
              kind: "lexicon_replaced",
              actor: "admin:admin-sub",
              detail: "revision=3 terms=2",
              createdAt: 1_700_000_000,
            },
          ],
          nextCursor: "next",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(directoryPage));

    await expect(getModerationLexicon()).resolves.toEqual(lexicon);
    await expect(
      replaceModerationLexicon({
        expectedRevision: 2,
        terms: lexicon.terms,
        actorAuthSub: "admin-sub",
      }),
    ).resolves.toEqual(lexicon);
    await expect(getModerationUser("sub/recipient")).resolves.toEqual(userDetail);
    await expect(getModerationSummaries(["sub-recipient"])).resolves.toEqual(summaries);
    await expect(
      createModerationWarning("sub-recipient", {
        reason: "Repeated spam",
        actorAuthSub: "admin-sub",
      }),
    ).resolves.toEqual({ warning: adminWarning });
    await expect(
      revokeModerationWarning("sub-recipient", "warning-1", { actorAuthSub: "admin-sub" }),
    ).resolves.toEqual({ warning: adminWarning });
    await expect(
      banUserFromMessaging("sub-recipient", {
        durationSeconds: 3600,
        reason: "Repeated spam",
        actorAuthSub: "admin-sub",
      }),
    ).resolves.toEqual({ ban: adminBan });
    await expect(
      unbanUserFromMessaging("sub-recipient", { actorAuthSub: "admin-sub" }),
    ).resolves.toEqual({ success: true });
    await expect(
      listModerationEvents({ limit: 20, cursor: "cursor-1" }),
    ).resolves.toMatchObject({ nextCursor: "next" });
    await expect(
      getModerationDirectory({
        authSubs: ["sub-recipient"],
        limit: 20,
        offset: 0,
        banStatus: "active",
        warningStatus: "active",
        minWarnings: 1,
        sort: "ban_expiry",
        direction: "asc",
      }),
    ).resolves.toEqual(directoryPage);

    const calls = fetchMock.mock.calls.map(([url, init]) => ({
      url: url as string,
      init: init as RequestInit,
    }));
    for (const call of calls) {
      expect((call.init.headers as Record<string, string>).authorization).toBe(
        "Bearer admin-secret-token",
      );
    }
    expect(calls.map((call) => call.url)).toEqual([
      "http://message.test:8084/message/api/v1/admin/moderation/lexicon",
      "http://message.test:8084/message/api/v1/admin/moderation/lexicon",
      "http://message.test:8084/message/api/v1/admin/moderation/users/sub%2Frecipient",
      "http://message.test:8084/message/api/v1/admin/moderation/users/summaries",
      "http://message.test:8084/message/api/v1/admin/moderation/users/sub-recipient/warnings",
      "http://message.test:8084/message/api/v1/admin/moderation/users/sub-recipient/warnings/warning-1/revoke",
      "http://message.test:8084/message/api/v1/admin/moderation/users/sub-recipient/ban",
      "http://message.test:8084/message/api/v1/admin/moderation/users/sub-recipient/unban",
      "http://message.test:8084/message/api/v1/admin/moderation/events?limit=20&cursor=cursor-1",
      "http://message.test:8084/message/api/v1/admin/moderation/directory",
    ]);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({
      expectedRevision: 2,
      terms: lexicon.terms,
      actorAuthSub: "admin-sub",
    });
    expect(calls[1]!.init.method).toBe("PUT");
    expect(JSON.parse(String(calls[2]!.init.body ?? "null"))).toBeNull();
    expect(calls[2]!.init.method).toBe("GET");
    expect(JSON.parse(String(calls[3]!.init.body))).toEqual({ authSubs: ["sub-recipient"] });
    expect(JSON.parse(String(calls[4]!.init.body))).toEqual({
      reason: "Repeated spam",
      actorAuthSub: "admin-sub",
    });
    expect(JSON.parse(String(calls[5]!.init.body))).toEqual({ actorAuthSub: "admin-sub" });
    expect(JSON.parse(String(calls[6]!.init.body))).toEqual({
      durationSeconds: 3600,
      reason: "Repeated spam",
      actorAuthSub: "admin-sub",
    });
    expect(JSON.parse(String(calls[7]!.init.body))).toEqual({ actorAuthSub: "admin-sub" });
    expect(JSON.parse(String(calls[9]!.init.body))).toEqual({
      authSubs: ["sub-recipient"],
      limit: 20,
      offset: 0,
      banStatus: "active",
      warningStatus: "active",
      minWarnings: 1,
      sort: "ban_expiry",
      direction: "asc",
    });
    expect(calls[9]!.init.method).toBe("POST");
    expect(calls[4]!.init.method).toBe("POST");
  });

  it("omits optional moderation fields and validates admin moderation inputs locally", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ warning: adminWarning }))
      .mockResolvedValueOnce(jsonResponse({ warning: adminWarning }))
      .mockResolvedValueOnce(jsonResponse({ ban: adminBan }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ ...directoryPage, users: [], total: 0 }));
    await createModerationWarning("sub-recipient", { reason: "Manual" });
    await revokeModerationWarning("sub-recipient", "warning-1");
    await banUserFromMessaging("sub-recipient", { durationSeconds: 60 });
    await unbanUserFromMessaging("sub-recipient");
    await expect(getModerationDirectory({ authSubs: [] })).resolves.toMatchObject({ total: 0 });
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      reason: "Manual",
    });
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).toEqual(
      {},
    );
    expect(JSON.parse(String((fetchMock.mock.calls[2] as [string, RequestInit])[1].body))).toEqual({
      durationSeconds: 60,
    });
    expect(JSON.parse(String((fetchMock.mock.calls[3] as [string, RequestInit])[1].body))).toEqual(
      {},
    );
    expect(JSON.parse(String((fetchMock.mock.calls[4] as [string, RequestInit])[1].body))).toEqual({
      authSubs: [],
    });

    fetchMock.mockClear();
    const invalidCalls: Array<Promise<unknown>> = [
      replaceModerationLexicon({ expectedRevision: 0, terms: [] }),
      replaceModerationLexicon({ expectedRevision: 1.5, terms: [] }),
      replaceModerationLexicon({
        expectedRevision: 1,
        terms: [{ term: "x", action: "warn" } as never],
      }),
      replaceModerationLexicon({
        expectedRevision: 1,
        terms: Array.from({ length: 5001 }, () => "x"),
      }),
      getModerationUser(""),
      getModerationSummaries(Array.from({ length: 101 }, (_, i) => `sub-${i}`)),
      getModerationSummaries([""]),
      getModerationDirectory({ authSubs: Array.from({ length: 101 }, (_, i) => `sub-${i}`) }),
      getModerationDirectory({ authSubs: ["a", "a"] }),
      getModerationDirectory({ authSubs: [""] }),
      getModerationDirectory({ limit: 0 }),
      getModerationDirectory({ limit: 101 }),
      getModerationDirectory({ offset: -1 }),
      getModerationDirectory({ offset: 1_000_001 }),
      getModerationDirectory({ banStatus: "all" as never }),
      getModerationDirectory({ warningStatus: "revoked" as never }),
      getModerationDirectory({ minWarnings: -1 }),
      getModerationDirectory({ minWarnings: 1_000_001 }),
      getModerationDirectory({ minWarnings: 1.5 }),
      getModerationDirectory({ sort: "username" as never }),
      getModerationDirectory({ direction: "up" as never }),
      createModerationWarning("sub-recipient", { reason: 2 as never }),
      revokeModerationWarning("", "warning-1"),
      banUserFromMessaging("sub-recipient", { durationSeconds: 0 }),
      banUserFromMessaging("sub-recipient", {
        durationSeconds: 315_360_001,
      }),
      banUserFromMessaging("sub-recipient", {
        durationSeconds: 60,
        reason: 2 as never,
      }),
      banUserFromMessaging("sub-recipient", { durationSeconds: 60, actorAuthSub: "" }),
      unbanUserFromMessaging("sub-recipient", { actorAuthSub: "" }),
      listModerationEvents({ limit: 0 }),
      listModerationEvents({ limit: 101 }),
    ];
    for (const promise of invalidCalls) {
      await expect(promise).rejects.toMatchObject({ code: "invalid_request" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
