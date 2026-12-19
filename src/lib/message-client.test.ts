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
  confirmAddress,
  deleteAddress,
  deleteInboxItem,
  getAddress,
  getInboxItem,
  getMessageSettings,
  getMessageStats,
  getOutboxItem,
  isAddressState,
  isGcResponse,
  isInboxList,
  isMessageAdminConfigured,
  isMessageConfigured,
  isMessageSettings,
  isMessageStats,
  isOutboxDetail,
  listInbox,
  listOutbox,
  logMessageFailure,
  normalizeAuthError,
  putAddress,
  runMessageGc,
  sendMessage,
  setForwarding,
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
    expect(isOutboxDetail({ message, deliveries: [delivery], emailJobs: [emailJob] })).toBe(true);
    expect(isOutboxDetail({ message, deliveries: [delivery], emailJobs: [{ id: "x" }] })).toBe(false);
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
        jsonResponse({ message, deliveries: [delivery], emailJobs: [emailJob] }),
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
