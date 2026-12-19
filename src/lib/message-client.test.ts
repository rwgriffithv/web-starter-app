import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth-client")>();
  return { ...actual, mintCapability: vi.fn() };
});

import { AuthServiceError, mintCapability } from "./auth-client";
import {
  MESSAGE_GC_TIMEOUT_MS,
  MESSAGE_MUTATION_TIMEOUT_MS,
  MESSAGE_READ_TIMEOUT_MS,
  MessageServiceError,
  batchGroupMembers,
  confirmAddress,
  createGroup,
  createThread,
  deleteAddress,
  deleteGroup,
  deleteInboxItem,
  getAddress,
  getGroup,
  getInboxItem,
  getMessageSettings,
  getMessageStats,
  getOutboxItem,
  getThread,
  isAddressState,
  isConversationResult,
  isCreateGroupResult,
  isDeliverySummary,
  isEmailJobSummary,
  isFanoutAdminJob,
  isFanoutJobsList,
  isFanoutRetryResult,
  isFanoutView,
  isGcResponse,
  isGroupList,
  isGroupMember,
  isGroupMemberResult,
  isGroupMembersList,
  isGroupMessagesList,
  isGroupRef,
  isGroupResult,
  isInboxList,
  isMembershipBatchResult,
  isMessageAdminConfigured,
  isMessageConfigured,
  isMessageGroup,
  isMessageListItem,
  isMessageSettings,
  isMessageStats,
  isOutboxDetail,
  isOutboxFanout,
  isThread,
  isThreadMessagesList,
  isThreadParticipantsList,
  isThreadResult,
  isThreadSummary,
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
  retryFanoutJob,
  runMessageGc,
  sendGroupMessage,
  sendMessage,
  sendThreadMessage,
  setForwarding,
  updateGroupMemberRole,
  updateInboxState,
  updateMessageSettings,
} from "./message-client";

const fetchMock = vi.fn();
const mockMint = vi.mocked(mintCapability);

const capability = {
  token: "cap-token",
  jti: "jti-1",
  expiresAt: 1_900_000_000,
  purpose: "message_read",
  audience: "message",
  sub: "user:sub-sender",
};

const message = {
  id: "11111111-1111-4111-8111-111111111111",
  sourceApp: "app",
  senderPrincipal: "user:sub-sender",
  senderAuthSub: "sub-sender",
  senderKind: "user",
  kind: "demo_note",
  subject: "Hello",
  body: "Body text",
  idempotencyKey: "key-12345678",
  createdAt: 1_700_000_000,
};

const delivery = {
  id: "22222222-2222-4222-8222-222222222222",
  messageId: message.id,
  recipientAuthSub: "sub-recipient",
  state: "unread",
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const emailJob = {
  id: "job-1",
  purpose: "forward",
  authSub: "sub-recipient",
  deliveryId: delivery.id,
  state: "sent",
  attempts: 1,
  leasedUntil: 1_700_000_005,
  sentAt: 1_700_000_006,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_006,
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
  settings: { rate_limit_send: 30, soft_delete_retention_days: 90 },
  definitions: [
    {
      key: "rate_limit_send",
      label: "Messages sent per principal",
      default: 30,
      min: 1,
      max: 100000,
      unit: "req/window",
    },
    {
      key: "soft_delete_retention_days",
      label: "Soft-deleted delivery retention",
      default: 90,
      min: 1,
      max: 3650,
    },
  ],
};

const gcResult = {
  deliveriesPurged: 1,
  messagesPurged: 1,
  emailJobsPurged: 2,
  tombstonesCreated: 1,
  tombstonesPurged: 0,
  verificationHashesCleared: 0,
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function textResponse(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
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

describe("configuration", () => {
  it("requires only the URL for user routes and URL + token for admin", () => {
    expect(isMessageConfigured()).toBe(true);
    expect(isMessageAdminConfigured()).toBe(true);
    delete process.env.MESSAGE_API_TOKEN;
    expect(isMessageConfigured()).toBe(true);
    expect(isMessageAdminConfigured()).toBe(false);
    delete process.env.MESSAGE_SERVICE_URL;
    expect(isMessageConfigured()).toBe(false);
    expect(isMessageAdminConfigured()).toBe(false);
  });

  it("fails before any auth or message fetch when unconfigured", async () => {
    delete process.env.MESSAGE_SERVICE_URL;
    await expect(listInbox("session", { state: "active", limit: 20 })).rejects.toMatchObject({
      name: "MessageServiceError",
      source: "config",
      code: "not_configured",
    });
    expect(mockMint).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();

    process.env.MESSAGE_SERVICE_URL = "http://message.test:8084";
    delete process.env.MESSAGE_API_TOKEN;
    await expect(getMessageStats()).rejects.toMatchObject({
      name: "MessageServiceError",
      source: "config",
      code: "not_configured",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("guards", () => {
  it("accepts valid envelopes and rejects malformed ones", () => {
    expect(isInboxList({ items: [{ delivery, message }] })).toBe(true);
    expect(isInboxList({ items: [{ delivery: { ...delivery, state: "deleted" }, message }] })).toBe(
      false,
    );
    expect(isInboxList({ items: [], nextCursor: 3 })).toBe(false);
    const outboxDetail = {
      message,
      deliveries: [delivery],
      emailJobs: [emailJob],
      recipientLimit: 1,
      deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
      emailJobSummary: { pending: 0, sending: 0, sent: 1, failed: 0, skipped: 0, total: 1 },
      deliveriesHasMore: false,
      emailJobsHasMore: false,
    };
    expect(isOutboxDetail(outboxDetail)).toBe(true);
    expect(isOutboxDetail({ ...outboxDetail, emailJobs: [{ id: "x" }] })).toBe(false);
    expect(isOutboxDetail({ ...outboxDetail, recipientLimit: undefined })).toBe(false);
    expect(isOutboxDetail({ ...outboxDetail, deliveriesHasMore: undefined })).toBe(false);
    expect(isOutboxDetail({ ...outboxDetail, emailJobsHasMore: "no" })).toBe(false);
    expect(
      isOutboxDetail({ ...outboxDetail, deliverySummary: { ...outboxDetail.deliverySummary, total: -1 } }),
    ).toBe(false);
    expect(
      isOutboxDetail({ ...outboxDetail, emailJobSummary: { pending: 0 } }),
    ).toBe(false);
    expect(
      isOutboxDetail({
        ...outboxDetail,
        group: { id: "g1", label: "team", kind: "list", postPolicy: "members", memberVisibility: "members" },
        thread: { id: "t1", label: "topic", rootMessageId: message.id },
        fanout: {
          state: "pending",
          membershipVersion: 1,
          recipientLimit: 10,
          targetCount: 2,
          deliveredCount: 1,
          attempts: 1,
        },
        nextDeliveriesCursor: "dnext",
        nextEmailJobsCursor: "enext",
      }),
    ).toBe(true);
    expect(isOutboxDetail({ ...outboxDetail, fanout: { state: "pending" } })).toBe(false);
    expect(isOutboxDetail({ ...outboxDetail, group: { id: "g1" } })).toBe(false);
    expect(isOutboxDetail({ ...outboxDetail, thread: { id: 7 } })).toBe(false);
    expect(isAddressState({ address: null, verified: false, forwardToEmail: true })).toBe(true);
    expect(isAddressState({ address: 4, verified: false, forwardToEmail: true })).toBe(false);
    expect(isMessageStats(stats)).toBe(true);
    expect(isMessageStats({ ...stats, emailJobs: { pending: 0 } })).toBe(false);
    expect(isMessageSettings(settings)).toBe(true);
    expect(
      isMessageSettings({ ...settings, settings: { rate_limit_send: 1.5 } }),
    ).toBe(false);
    expect(isGcResponse({ result: gcResult })).toBe(true);
    expect(isGcResponse(gcResult)).toBe(false);
    expect(isGcResponse({ result: { ...gcResult, deliveriesPurged: "1" } })).toBe(false);
  });
});

describe("user session helpers", () => {
  it("lists inbox with box: inbox, limit/state/cursor, and a capability header", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [{ delivery, message }] }));
    const result = await listInbox("session-token", {
      state: "archived",
      limit: 20,
      cursor: "abc",
    });
    expect(result.items).toHaveLength(1);
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_read",
      { box: "inbox" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://message.test:8084/message/api/v1/inbox?state=archived&limit=20&cursor=abc",
    );
    expect(init.headers).toMatchObject({
      authorization: "Capability cap-token",
      accept: "application/json",
    });
    expect(init.cache).toBe("no-store");
    expect(init.headers).not.toHaveProperty("content-type");
  });

  it("lists outbox with box: outbox and no state parameter", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [message], nextCursor: "next" }));
    const result = await listOutbox("session-token", { limit: 20 });
    expect(result.nextCursor).toBe("next");
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_read",
      { box: "outbox" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("http://message.test:8084/message/api/v1/outbox?limit=20");
  });

  it("reads inbox and outbox details including serialized email-job fields", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ delivery, message }))
      .mockResolvedValueOnce(
        jsonResponse({
          message,
          deliveries: [delivery],
          emailJobs: [emailJob],
          recipientLimit: 1,
          deliveriesHasMore: false,
          emailJobsHasMore: false,
          nextDeliveriesCursor: "dn",
        }),
      );
    await getInboxItem("session-token", "d/1");
    await getOutboxItem("session-token", "m 1");
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/inbox/d%2F1",
    );
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/outbox/m%201",
    );
  });

  it("updates and deletes inbox deliveries with mutation timeouts", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ delivery: { ...delivery, state: "read" } }));
    await updateInboxState("session-token", delivery.id, "read");
    const [patchUrl, patchInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(patchUrl).toBe(
      `http://message.test:8084/message/api/v1/inbox/${delivery.id}`,
    );
    expect(patchInit.method).toBe("PATCH");
    expect(JSON.parse(String(patchInit.body))).toEqual({ state: "read" });
    expect(patchInit.headers).toMatchObject({ "content-type": "application/json" });
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_read",
      { box: "inbox" },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true }));
    await deleteInboxItem("session-token", delivery.id);
    const [, deleteInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(deleteInit.method).toBe("DELETE");
  });

  it("sends one point-to-point message with the exact capability payload and no sourceApp", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ message, deliveries: [delivery], idempotentReplay: false }, 201),
    );
    const result = await sendMessage("session-token", "sub-recipient", {
      subject: "Hello",
      body: "Body text",
      idempotencyKey: "key-12345678",
      forwardToEmail: true,
    });
    expect(result.idempotentReplay).toBe(false);
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_send",
      { max_recipients: 1 },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://message.test:8084/message/api/v1/messages");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      recipients: ["sub-recipient"],
      kind: "demo_note",
      subject: "Hello",
      body: "Body text",
      idempotencyKey: "key-12345678",
      forwardToEmail: true,
    });
    expect(body).not.toHaveProperty("sourceApp");
    expect(body).not.toHaveProperty("data");
    expect(body).not.toHaveProperty("actionUrl");
    expect(body).not.toHaveProperty("sourceRef");
  });

  it("reads and mutates forwarding address and preference with box-free address claims", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ address: "a@example.test", verified: true, forwardToEmail: true }),
      )
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true }))
      .mockResolvedValueOnce(jsonResponse({ success: true, forwardToEmail: false }));

    await expect(getAddress("session-token")).resolves.toEqual({
      address: "a@example.test",
      verified: true,
      forwardToEmail: true,
    });
    await putAddress("session-token", {
      address: "a@example.test",
      verificationUrl: "https://app.example.test/messages/settings/confirm",
    });
    await confirmAddress("session-token", "confirm-token");
    await deleteAddress("session-token");
    await setForwarding("session-token", false);

    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/addresses/confirm",
      "http://message.test:8084/message/api/v1/addresses",
      "http://message.test:8084/message/api/v1/preferences",
    ]);
    expect(calls.map(([, init]) => init.method)).toEqual([
      "GET",
      "PUT",
      "POST",
      "DELETE",
      "PATCH",
    ]);
    expect(JSON.parse(String(calls[1]![1].body))).toEqual({
      address: "a@example.test",
      verificationUrl: "https://app.example.test/messages/settings/confirm",
    });
    expect(JSON.parse(String(calls[2]![1].body))).toEqual({ token: "confirm-token" });
    expect(JSON.parse(String(calls[4]![1].body))).toEqual({ forwardToEmail: false });
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_address",
      { action: "manage" },
      undefined,
      { timeoutMs: MESSAGE_READ_TIMEOUT_MS },
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      "message_address",
      { action: "manage" },
      undefined,
      { timeoutMs: MESSAGE_MUTATION_TIMEOUT_MS },
    );
  });
});

describe("admin helpers", () => {
  it("uses the service bearer token for stats and settings", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(stats))
      .mockResolvedValueOnce(jsonResponse(settings));
    await expect(getMessageStats()).resolves.toEqual(stats);
    await expect(getMessageSettings()).resolves.toEqual(settings);
    const authHeaders = fetchMock.mock.calls.map(
      ([, init]) => (init as RequestInit).headers as Record<string, string>,
    );
    expect(authHeaders[0]?.authorization).toBe("Bearer admin-secret-token");
    expect(authHeaders[1]?.authorization).toBe("Bearer admin-secret-token");
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/admin/stats",
    );
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/admin/settings",
    );
  });

  it("patches settings with a flat numeric map", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ settings: { rate_limit_send: 40, soft_delete_retention_days: 60 } }),
    );
    const result = await updateMessageSettings({
      rate_limit_send: 40,
      soft_delete_retention_days: 60,
    });
    expect(result.settings.rate_limit_send).toBe(40);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://message.test:8084/message/api/v1/admin/settings");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      rate_limit_send: 40,
      soft_delete_retention_days: 60,
    });
  });
});

describe("error normalization", () => {
  it("normalizes capability-mint auth failures by credential", async () => {
    const expectCode = async (error: unknown, code: string) => {
      mockMint.mockRejectedValueOnce(error);
      await expect(listInbox("session-token", { state: "active", limit: 20 })).rejects.toMatchObject({
        source: "auth",
        code,
      });
    };
    await expectCode(new AuthServiceError(401, "invalid_session"), "session_invalid");
    await expectCode(new AuthServiceError(400, "unknown_purpose"), "auth_contract_error");
    await expectCode(new AuthServiceError(403, "purpose_not_allowed"), "auth_contract_error");
    await expectCode(new AuthServiceError(429, "rate_limited"), "rate_limited");
    await expectCode(new AuthServiceError(503, "anything"), "auth_unavailable");
    await expectCode(new AuthServiceError(0, "auth service unavailable"), "auth_unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps management lookups and profile validation codes separately", () => {
    expect(normalizeAuthError(new AuthServiceError(404, "not_found"), "lookup")).toMatchObject({
      source: "auth",
      status: 404,
      code: "not_found",
    });
    expect(normalizeAuthError(new AuthServiceError(401, "unauthorized"), "lookup")).toMatchObject({
      code: "auth_contract_error",
    });
    expect(normalizeAuthError(new AuthServiceError(403, "forbidden"), "lookup")).toMatchObject({
      code: "auth_contract_error",
    });
    expect(normalizeAuthError(new AuthServiceError(429, "rate_limited"), "lookup")).toMatchObject({
      code: "rate_limited",
    });
    expect(normalizeAuthError(new AuthServiceError(503, "down"), "lookup")).toMatchObject({
      code: "auth_unavailable",
    });
    expect(
      normalizeAuthError(new AuthServiceError(401, "invalid_session"), "profile"),
    ).toMatchObject({ code: "session_invalid" });
    expect(
      normalizeAuthError(new AuthServiceError(403, "forbidden"), "profile"),
    ).toMatchObject({ code: "session_invalid" });
    expect(
      normalizeAuthError(new AuthServiceError(400, "name_too_long"), "profile"),
    ).toMatchObject({ status: 400, code: "name_too_long" });
    expect(
      normalizeAuthError(new AuthServiceError(400, "name_required"), "profile"),
    ).toMatchObject({ code: "name_required" });
    expect(
      normalizeAuthError(new AuthServiceError(400, "no_fields_provided"), "profile"),
    ).toMatchObject({ code: "no_fields_provided" });
    expect(
      normalizeAuthError(new AuthServiceError(429, "rate_limited"), "profile"),
    ).toMatchObject({ code: "rate_limited" });
    expect(
      normalizeAuthError(new AuthServiceError(500, "upstream broke"), "profile"),
    ).toMatchObject({ code: "auth_unavailable" });
    expect(normalizeAuthError(new Error("boom"), "mint")).toMatchObject({
      source: "auth",
      code: "auth_unavailable",
    });
  });

  it("maps service error codes and 429 rate limiting with Retry-After", async () => {
    fetchMock.mockResolvedValueOnce(textResponse(JSON.stringify({ error: "email_disabled" }), 409));
    await expect(
      putAddress("session-token", { address: "a@example.test", verificationUrl: "https://x.test" }),
    ).rejects.toMatchObject({ source: "message", status: 409, code: "email_disabled" });

    fetchMock.mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "7" } }));
    const rateError = await getMessageStats().catch((caught: unknown) => caught);
    expect(rateError).toBeInstanceOf(MessageServiceError);
    expect(rateError).toMatchObject({
      source: "message",
      status: 429,
      code: "rate_limited",
      retryAfterSeconds: 7,
    });

    fetchMock.mockResolvedValueOnce(
      textResponse(JSON.stringify({ error: "fanout_backlog_full" }), 429),
    );
    await expect(getMessageStats()).rejects.toMatchObject({
      source: "message",
      status: 429,
      code: "fanout_backlog_full",
    });

    fetchMock.mockResolvedValueOnce(textResponse("SECRET BODY", 500, { "retry-after": "soon" }));
    const malformed = await getMessageStats().catch((caught: unknown) => caught);
    expect(malformed).toMatchObject({ source: "message", status: 500, code: "http_500" });
    expect((malformed as Error).message).not.toContain("SECRET BODY");
    expect((malformed as MessageServiceError).retryAfterSeconds).toBeUndefined();
  });

  it("rejects invalid responses without echoing the payload", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ items: [{ nope: "SECRET" }] }));
    const error = await listInbox("session-token", { state: "active", limit: 20 }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ source: "message", status: 0, code: "invalid_response" });
    expect((error as Error).message).not.toContain("SECRET");
  });

  it("maps transport timeouts and network failures", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "TimeoutError"));
    await expect(getMessageStats()).rejects.toMatchObject({
      source: "message",
      status: 0,
      code: "timeout",
      timedOut: true,
    });

    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(getMessageStats()).rejects.toMatchObject({
      source: "message",
      status: 0,
      code: "unavailable",
      timedOut: false,
    });
  });

  it("logs only operation and sanitized metadata", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    logMessageFailure(
      "send message",
      new MessageServiceError({
        source: "message",
        status: 400,
        code: "invalid_request",
      }),
    );
    logMessageFailure("send message", new TypeError("SECRET subject and token"));
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("send message");
    expect(logged).toContain("source=message status=400 code=invalid_request");
    expect(logged).toContain("TypeError");
    expect(logged).not.toContain("SECRET");
    warn.mockRestore();
  });
});

describe("GC", () => {
  it("returns the result envelope with a 12 s client budget", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValueOnce(jsonResponse({ result: gcResult }));
    await expect(runMessageGc()).resolves.toEqual(gcResult);
    expect(timeout.mock.calls.map(([ms]) => ms)).toContain(MESSAGE_GC_TIMEOUT_MS);
    expect(MESSAGE_GC_TIMEOUT_MS).toBe(12_000);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://message.test:8084/message/api/v1/admin/maintenance/gc");
    expect(init.method).toBe("POST");
  });

  it("maps timeout and mid-GC transport failure to gc_partial", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "TimeoutError"));
    await expect(runMessageGc()).rejects.toMatchObject({
      source: "message",
      code: "gc_partial",
      timedOut: true,
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => {
        throw new TypeError("terminated");
      },
    });
    await expect(runMessageGc()).rejects.toMatchObject({
      source: "message",
      code: "gc_partial",
      timedOut: false,
    });
  });
});


const group = {
  id: "44444444-4444-4444-8444-444444444444",
  label: "team",
  kind: "room" as const,
  postPolicy: "members" as const,
  memberVisibility: "members" as const,
  memberLimit: 50,
  memberCount: 2,
  membershipVersion: 3,
  role: "owner" as const,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_010,
};

const groupRef = {
  id: group.id,
  label: group.label,
  kind: group.kind,
  postPolicy: group.postPolicy,
  memberVisibility: group.memberVisibility,
};

const member = {
  authSub: "sub-member",
  role: "member" as const,
  addedAt: 1_700_000_005,
};

const thread = {
  id: "55555555-5555-4555-8555-555555555555",
  groupId: group.id,
  label: "topic",
  rootMessageId: message.id,
  createdAt: 1_700_000_000,
  updatedAt: 1_700_000_000,
};

const listItem = {
  message: { ...message, groupId: group.id, threadId: thread.id },
  delivery: {
    id: delivery.id,
    state: "unread" as const,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
  },
  thread: { id: thread.id, label: "topic", rootMessageId: message.id },
};

const fanout = {
  state: "pending" as const,
  membershipVersion: 3,
  recipientLimit: 1000,
  targetCount: 2,
  deliveredCount: 1,
  attempts: 1,
};

const conversation = {
  message: listItem.message,
  thread,
  fanout,
  idempotentReplay: false,
};

describe("conversation guards", () => {
  it("validates groups, members, threads, list items, and fanout envelopes", () => {
    expect(isGroupRef(groupRef)).toBe(true);
    expect(isGroupRef({ ...groupRef, kind: "forum" })).toBe(false);
    expect(isMessageGroup(group)).toBe(true);
    expect(isMessageGroup({ ...group, role: "admin" })).toBe(false);
    expect(isMessageGroup({ ...group, memberCount: "2" })).toBe(false);
    expect(isGroupMember(member)).toBe(true);
    expect(isGroupMember({ ...member, role: "admin" })).toBe(false);
    expect(isThread(thread)).toBe(true);
    expect(isThread({ ...thread, rootMessageId: 7 })).toBe(false);
    expect(isThreadSummary({ id: thread.id, label: "topic" })).toBe(true);
    expect(isThreadSummary({ label: "topic" })).toBe(false);
    expect(
      isMessageListItem({
        message,
        delivery: { id: "d1", state: "unread", createdAt: 1, updatedAt: 2 },
      }),
    ).toBe(true);
    expect(
      isMessageListItem({
        message,
        delivery: { id: "d1", state: "unread", recipientAuthSub: "leak", createdAt: 1, updatedAt: 2 },
      }),
    ).toBe(true);
    expect(isMessageListItem({ message, delivery: { id: "d1", state: "deleted" } })).toBe(false);
    expect(isGroupList({ groups: [group], nextCursor: "next" })).toBe(true);
    expect(isGroupList({ groups: [{ ...group, extra: true }] })).toBe(true);
    expect(isGroupList({ groups: [{}] })).toBe(false);
    expect(isCreateGroupResult({ group, created: false })).toBe(true);
    expect(isCreateGroupResult({ group, created: "no" })).toBe(false);
    expect(isGroupResult({ group })).toBe(true);
    expect(isGroupMemberResult({ member })).toBe(true);
    expect(isGroupMembersList({ members: [member], nextCursor: "n" })).toBe(true);
    expect(
      isMembershipBatchResult({
        added: 1,
        removed: 0,
        unchanged: 2,
        memberCount: 3,
        membershipVersion: 4,
      }),
    ).toBe(true);
    expect(isMembershipBatchResult({ added: -1, removed: 0, unchanged: 0, memberCount: 0, membershipVersion: 0 })).toBe(true);
    expect(isMembershipBatchResult({ added: 1 })).toBe(false);
    expect(isGroupMessagesList({ messages: [listItem], nextCursor: "n" })).toBe(true);
    expect(isGroupMessagesList({ messages: [{ message }] })).toBe(true);
    expect(isThreadResult({ thread })).toBe(true);
    expect(isThreadMessagesList({ messages: [listItem] })).toBe(true);
    expect(
      isThreadParticipantsList({
        participants: [{ authSub: "sub-a", addedAt: 1 }],
        nextCursor: "n",
      }),
    ).toBe(true);
    expect(isThreadParticipantsList({ participants: [{ authSub: "sub-a" }] })).toBe(false);
    expect(isFanoutView(fanout)).toBe(true);
    expect(isFanoutView({ ...fanout, state: "paused" })).toBe(false);
    expect(isConversationResult(conversation)).toBe(true);
    expect(isConversationResult({ ...conversation, idempotentReplay: "no" })).toBe(false);
    expect(isConversationResult({ message, idempotentReplay: false })).toBe(true);
    expect(
      isOutboxFanout({
        ...fanout,
        lastError: "boom",
        failedAt: 1_700_000_020,
      }),
    ).toBe(true);
    expect(isOutboxFanout({ ...fanout, failedAt: 1.5 })).toBe(false);
    expect(
      isDeliverySummary({ unread: 1, read: 2, archived: 3, deleted: 4, total: 10 }),
    ).toBe(true);
    expect(
      isDeliverySummary({ unread: 1, read: 2, archived: 3, deleted: 4, total: -1 }),
    ).toBe(false);
    expect(
      isEmailJobSummary({
        pending: 1,
        sending: 2,
        sent: 3,
        failed: 4,
        skipped: 5,
        total: 15,
      }),
    ).toBe(true);
    expect(isEmailJobSummary({ pending: 1 })).toBe(false);
    const job = {
      messageId: message.id,
      groupId: group.id,
      state: "failed" as const,
      membershipVersion: 3,
      targetCount: 100,
      deliveredCount: 40,
      attempts: 5,
      lastError: "db",
      failedAt: 1_700_000_030,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_030,
    };
    expect(isFanoutAdminJob(job)).toBe(true);
    expect(isFanoutAdminJob({ ...job, state: "complete" })).toBe(true);
    expect(isFanoutAdminJob({ ...job, attempts: 1.5 })).toBe(false);
    expect(isFanoutJobsList({ jobs: [job], nextCursor: "next" })).toBe(true);
    expect(isFanoutJobsList({ jobs: [{}] })).toBe(false);
    expect(isFanoutRetryResult({ success: true, job })).toBe(true);
    expect(isFanoutRetryResult({ success: true })).toBe(false);
  });
});

describe("group helpers", () => {
  it("lists, reads, creates, patches, deletes, and manages members with scoped capabilities", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ groups: [group], nextCursor: "gnext" }))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ group, created: true }, 201))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ group }))
      .mockResolvedValueOnce(jsonResponse({ members: [member], nextCursor: "mnext" }))
      .mockResolvedValueOnce(
        jsonResponse({ added: 1, removed: 0, unchanged: 0, memberCount: 2, membershipVersion: 4 }),
      )
      .mockResolvedValueOnce(jsonResponse({ member }))
      .mockResolvedValueOnce(jsonResponse({ messages: [listItem], nextCursor: "msgnext" }));

    await listGroups("session-token", {
      scope: "all",
      limit: 50,
      cursor: "c1",
      includeDeleted: true,
    });
    await getGroup("session-token", "all", "g/1");
    await createGroup(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      {
        label: "team",
        kind: "room",
        postPolicy: "members",
        memberVisibility: "members",
        memberLimit: 20,
      },
    );
    await patchGroup("session-token", { scope: "all", maxMembers: 500 }, group.id, {
      memberLimit: 100,
    });
    await deleteGroup("session-token", { scope: "all", maxMembers: 500 }, group.id);
    await listGroupMembers("session-token", "member", group.id, { limit: 50, cursor: "m1" });
    await batchGroupMembers("session-token", { scope: "owned", maxMembers: 20 }, group.id, {
      add: ["sub-a"],
      remove: ["sub-b"],
    });
    await updateGroupMemberRole(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      group.id,
      "sub-a",
      "owner",
    );
    await listGroupMessages("session-token", "member", group.id, { limit: 20, cursor: "x" });

    expect(mockMint.mock.calls.map(([token, purpose, claims]) => [token, purpose, claims])).toEqual([
      ["session-token", "message_read", { box: "none", group_scope: "all" }],
      ["session-token", "message_read", { box: "none", group_scope: "all" }],
      ["session-token", "message_group_manage", { scope: "owned", max_members: 20 }],
      ["session-token", "message_group_manage", { scope: "all", max_members: 500 }],
      ["session-token", "message_group_manage", { scope: "all", max_members: 500 }],
      ["session-token", "message_read", { box: "none", group_scope: "member" }],
      ["session-token", "message_group_manage", { scope: "owned", max_members: 20 }],
      ["session-token", "message_group_manage", { scope: "owned", max_members: 20 }],
      ["session-token", "message_read", { box: "none", group_scope: "member" }],
    ]);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://message.test:8084/message/api/v1/groups?limit=50&cursor=c1&includeDeleted=true",
      "http://message.test:8084/message/api/v1/groups/g%2F1",
      "http://message.test:8084/message/api/v1/groups",
      `http://message.test:8084/message/api/v1/groups/${group.id}`,
      `http://message.test:8084/message/api/v1/groups/${group.id}`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/members?limit=50&cursor=m1`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/members`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/members/sub-a`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/messages?limit=20&cursor=x`,
    ]);
    expect(calls.map(([, init]) => init.method)).toEqual([
      "GET", "GET", "POST", "PATCH", "DELETE", "GET", "POST", "PATCH", "GET",
    ]);
    expect(JSON.parse(String(calls[2]![1].body))).toEqual({
      label: "team",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 20,
    });
    expect(JSON.parse(String(calls[3]![1].body))).toEqual({ memberLimit: 100 });
    expect(JSON.parse(String(calls[6]![1].body))).toEqual({
      add: ["sub-a"],
      remove: ["sub-b"],
    });
    expect(JSON.parse(String(calls[7]![1].body))).toEqual({ role: "owner" });
  });

  it("lists groups with optional query omission and defaults includeDeleted off", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ groups: [] }));
    await listGroups("session-token", { scope: "member", limit: 20 });
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/groups?limit=20",
    );
  });
});

describe("thread and conversation helpers", () => {
  it("creates threads, reads thread pages/participants, and replies with exact payloads", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ thread, message: conversation.message, idempotentReplay: false }, 201))
      .mockResolvedValueOnce(jsonResponse({ thread }))
      .mockResolvedValueOnce(jsonResponse({ messages: [listItem], nextCursor: "tnext" }))
      .mockResolvedValueOnce(
        jsonResponse({ participants: [{ authSub: "sub-a", addedAt: 1 }], nextCursor: "pnext" }),
      )
      .mockResolvedValueOnce(jsonResponse(conversation))
      .mockResolvedValueOnce(jsonResponse(conversation))
      .mockResolvedValueOnce(jsonResponse(conversation));

    await createThread("session-token", 1_000, {
      kind: "demo_note",
      subject: "Root",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      rootMessageId: message.id,
      label: "topic",
      recipients: ["sub-b"],
    });
    await getThread("session-token", "member", thread.id);
    await listThreadMessages("session-token", "member", thread.id, { limit: 20, cursor: "c1" });
    await listThreadParticipants("session-token", "all", thread.id, { limit: 50, cursor: "p1" });
    await sendThreadMessage("session-token", 1_000, thread.id, {
      kind: "demo_note",
      subject: "Reply",
      body: "Body",
      data: { key: 1 },
      actionUrl: "https://app.example.test/x",
      sourceRef: "ref-1",
      idempotencyKey: "key-12345678",
      forwardToEmail: true,
      replyToMessageId: message.id,
      recipients: ["sub-b"],
    });
    await sendGroupMessage("session-token", 2_000, group.id, {
      kind: "demo_note",
      subject: "Group",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      threadLabel: "topic",
    });
    await sendGroupMessage("session-token", 2_000, group.id, {
      kind: "demo_note",
      subject: "Group 2",
      body: "Body",
      idempotencyKey: "key-12345679",
      forwardToEmail: false,
    });

    expect(mockMint.mock.calls.map(([token, purpose, claims]) => [token, purpose, claims])).toEqual([
      ["session-token", "message_send", { max_recipients: 1000 }],
      ["session-token", "message_read", { box: "none", group_scope: "member" }],
      ["session-token", "message_read", { box: "none", group_scope: "member" }],
      ["session-token", "message_read", { box: "none", group_scope: "all" }],
      ["session-token", "message_send", { max_recipients: 1000 }],
      ["session-token", "message_send", { max_recipients: 2000 }],
      ["session-token", "message_send", { max_recipients: 2000 }],
    ]);
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://message.test:8084/message/api/v1/threads",
      `http://message.test:8084/message/api/v1/threads/${thread.id}`,
      `http://message.test:8084/message/api/v1/threads/${thread.id}/messages?limit=20&cursor=c1`,
      `http://message.test:8084/message/api/v1/threads/${thread.id}/participants?limit=50&cursor=p1`,
      `http://message.test:8084/message/api/v1/threads/${thread.id}/messages`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/messages`,
      `http://message.test:8084/message/api/v1/groups/${group.id}/messages`,
    ]);
    expect(JSON.parse(String(calls[0]![1].body))).toEqual({
      rootMessageId: message.id,
      label: "topic",
      recipients: ["sub-b"],
      kind: "demo_note",
      subject: "Root",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
    });
    expect(JSON.parse(String(calls[4]![1].body))).toEqual({
      replyToMessageId: message.id,
      recipients: ["sub-b"],
      kind: "demo_note",
      subject: "Reply",
      body: "Body",
      data: { key: 1 },
      actionUrl: "https://app.example.test/x",
      sourceRef: "ref-1",
      idempotencyKey: "key-12345678",
      forwardToEmail: true,
    });
    expect(JSON.parse(String(calls[5]![1].body))).toEqual({
      threadLabel: "topic",
      kind: "demo_note",
      subject: "Group",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
    });
    expect(JSON.parse(String(calls[6]![1].body))).not.toHaveProperty("threadLabel");
  });
});

describe("outbox pagination and fanout admin helpers", () => {
  it("requests paginated outbox details with optional cursors and limits", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          message,
          deliveries: [delivery],
          emailJobs: [emailJob],
          recipientLimit: 1,
          deliveriesHasMore: true,
          emailJobsHasMore: false,
          nextDeliveriesCursor: "dn",
          nextEmailJobsCursor: "en",
          deliverySummary: { unread: 1, read: 0, archived: 0, deleted: 0, total: 1 },
          emailJobSummary: { pending: 0, sending: 0, sent: 1, failed: 0, skipped: 0, total: 1 },
          group: groupRef,
          thread: { id: thread.id, label: "topic", rootMessageId: message.id },
          fanout: { ...fanout, state: "failed", lastError: "x", failedAt: 1_700_000_020 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          message,
          deliveries: [],
          emailJobs: [],
          recipientLimit: 1,
          deliveriesHasMore: false,
          emailJobsHasMore: false,
          nextDeliveriesCursor: "dn",
        }),
      );
    const result = await getOutboxItem("session-token", "m 1", {
      deliveriesLimit: 20,
      deliveriesCursor: "dc",
      emailJobsLimit: 10,
      emailJobsCursor: "ec",
    });
    expect(result.deliveriesHasMore).toBe(true);
    expect(result.fanout?.state).toBe("failed");
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/outbox/m%201?deliveriesLimit=20&deliveriesCursor=dc&emailJobsLimit=10&emailJobsCursor=ec",
    );
    const second = await getOutboxItem("session-token", "m2", { deliveriesCursor: "dc" });
    expect(second.nextDeliveriesCursor).toBe("dn");
    expect((fetchMock.mock.calls[1] as [string])[0]).toBe(
      "http://message.test:8084/message/api/v1/outbox/m2?deliveriesCursor=dc",
    );
  });

  it("lists and retries failed fanout jobs with the service token and no query when empty", async () => {
    const job = {
      messageId: message.id,
      groupId: group.id,
      state: "failed" as const,
      membershipVersion: 1,
      targetCount: 10,
      deliveredCount: 9,
      attempts: 2,
      lastError: "x",
      failedAt: 1_700_000_020,
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_020,
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jobs: [job], nextCursor: "next" }))
      .mockResolvedValueOnce(jsonResponse({ success: true, job }))
      .mockResolvedValueOnce(jsonResponse({ jobs: [] }));
    await listFanoutJobs();
    await retryFanoutJob("m/1");
    await listFanoutJobs({ limit: 20, state: "failed", cursor: "c1" });
    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls.map(([url]) => url)).toEqual([
      "http://message.test:8084/message/api/v1/admin/fanout",
      "http://message.test:8084/message/api/v1/admin/fanout/m%2F1/retry",
      "http://message.test:8084/message/api/v1/admin/fanout?limit=20&state=failed&cursor=c1",
    ]);
    expect((calls[1]![1].headers as Record<string, string>).authorization).toBe(
      "Bearer admin-secret-token",
    );
    expect(calls[1]![1].method).toBe("POST");
  });
});
