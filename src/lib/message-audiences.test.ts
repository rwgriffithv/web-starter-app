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

vi.mock("./message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./message-client")>();
  return {
    ...actual,
    createAudience: vi.fn(),
    getAudience: vi.fn(),
    addAudienceEntries: vi.fn(),
    sealAudience: vi.fn(),
    deleteAudience: vi.fn(),
    sendAudienceMessage: vi.fn(),
  };
});

import {
  MessageServiceError,
  addAudienceEntries,
  createAudience,
  deleteAudience,
  getAudience,
  sealAudience,
  sendAudienceMessage,
  type AudienceMetadata,
} from "./message-client";
import { groupSendBudget } from "./message-groups";
import {
  MESSAGE_BROADCASTS_CONFIG_KEY,
  broadcastIdempotencyKey,
  newBroadcastRecord,
  readBroadcastRecords,
  type MessageBroadcastRecord,
} from "./message-broadcasts";
import {
  addBroadcastAudienceEntries,
  broadcastAudienceContext,
  cleanupTerminalBroadcastRecord,
  composeBroadcastEnvelopeInput,
  createBroadcastAudience,
  deleteBroadcastAudience,
  fetchBroadcastAudience,
  isInvalidStateError,
  isNotFoundError,
  isTransientBroadcastError,
  reconcileBroadcastSent,
  sealBroadcastAudience,
  sendBroadcastAudience,
  sweepTerminalBroadcastAudiences,
} from "./message-audiences";

const mockCreate = vi.mocked(createAudience);
const mockGet = vi.mocked(getAudience);
const mockAdd = vi.mocked(addAudienceEntries);
const mockSeal = vi.mocked(sealAudience);
const mockDelete = vi.mocked(deleteAudience);
const mockSend = vi.mocked(sendAudienceMessage);

const ID_1 = "11111111-1111-4111-8111-111111111111";
const ID_2 = "22222222-2222-4222-8222-222222222222";
const ID_3 = "33333333-3333-4333-8333-333333333333";
const ID_4 = "44444444-4444-4444-8444-444444444444";
const NOW = 1_800_000_000;

const context = { token: "session-token", authSub: "sub-admin", maxRecipients: 1_000 };

const explicitCollecting: AudienceMetadata = {
  id: "aud-1",
  kind: "explicit",
  state: "collecting",
  entryCount: 0,
  createdAt: NOW,
};

const explicitSent: AudienceMetadata = {
  id: "aud-1",
  kind: "explicit",
  state: "sent",
  entryCount: 2,
  targetCount: 2,
  createdAt: NOW,
  sealedAt: NOW,
  sentAt: NOW + 1,
  messageId: "message-1",
};

function serviceError(
  code: string,
  status: number,
  source: "auth" | "message" | "config" = "message",
): MessageServiceError {
  return new MessageServiceError({ code, status, source });
}

function seedStoredRecord(record: MessageBroadcastRecord): void {
  const raw = state.get(MESSAGE_BROADCASTS_CONFIG_KEY);
  const current = raw ? (JSON.parse(raw) as MessageBroadcastRecord[]) : [];
  state.set(
    MESSAGE_BROADCASTS_CONFIG_KEY,
    JSON.stringify([
      ...current.filter((item) => item.broadcastId !== record.broadcastId),
      record,
    ]),
  );
}

function storedRecord(
  broadcastId: string,
  overrides: Partial<MessageBroadcastRecord> = {},
): MessageBroadcastRecord {
  const record: MessageBroadcastRecord = {
    ...newBroadcastRecord({
      broadcastId,
      excludeAuthSub: "sub-admin",
      subject: "Subject",
      body: "Body",
      nowSeconds: NOW,
    }),
    ...overrides,
  };
  seedStoredRecord(record);
  return record;
}

function readStored(broadcastId: string): MessageBroadcastRecord | undefined {
  return readBroadcastRecords(NOW + 10).find((record) => record.broadcastId === broadcastId);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.clear();
});

describe("broadcast audience context and wrappers", () => {
  it("mints every staged-audience call with the full groupSendBudget budget", async () => {
    const limits = {
      maxGroupMembers: 500,
      maxGroupRecipients: 2_500,
      maxGroupBatchRecipients: 300,
      maxSyncRecipients: 40,
    };
    const derived = broadcastAudienceContext("tok", "sub-admin", limits);
    expect(derived).toEqual({
      token: "tok",
      authSub: "sub-admin",
      maxRecipients: groupSendBudget(limits).maxRecipients,
    });

    mockCreate.mockResolvedValue({ audience: explicitCollecting, created: true });
    mockAdd.mockResolvedValue({ added: 1, unchanged: 0, entryCount: 1 });
    mockSeal.mockResolvedValue({
      ...explicitCollecting,
      state: "sealed",
      targetCount: 1,
      sealedAt: NOW,
    });
    const envelope = composeBroadcastEnvelopeInput({
      broadcastId: ID_1,
      subject: "s",
      body: "b",
      senderDisplayName: "Admin",
    });
    mockSend.mockResolvedValue({
      message: {
        id: "m1",
        sourceApp: "app",
        senderPrincipal: "service:message",
        senderKind: "service",
        contentProtection: "plaintext",
        contentEnvelope: envelope.contentEnvelope,
        idempotencyKey: envelope.idempotencyKey,
        createdAt: NOW,
      },
      fanout: {
        state: "pending",
        audienceKind: "explicit",
        recipientLimit: derived.maxRecipients,
        targetCount: 1,
        deliveredCount: 0,
        attempts: 0,
      },
      idempotentReplay: false,
    });

    await createBroadcastAudience(derived, { clientKey: "broadcast:id" });
    await createBroadcastAudience(derived);
    await addBroadcastAudienceEntries(derived, "aud-1", ["sub-a"]);
    await sealBroadcastAudience(derived, "aud-1");
    await sendBroadcastAudience(derived, "aud-1", envelope);

    expect(envelope).toMatchObject({
      idempotencyKey: broadcastIdempotencyKey(ID_1),
      contentProtection: "plaintext",
      senderDisplayName: "Admin",
    });
    expect(mockCreate).toHaveBeenNthCalledWith(
      1,
      "tok",
      derived.maxRecipients,
      { clientKey: "broadcast:id" },
    );
    expect(mockCreate).toHaveBeenNthCalledWith(2, "tok", derived.maxRecipients, {});
    expect(mockAdd).toHaveBeenCalledWith("tok", derived.maxRecipients, "aud-1", ["sub-a"]);
    expect(mockSeal).toHaveBeenCalledWith("tok", derived.maxRecipients, "aud-1");
    expect(mockSend).toHaveBeenCalledWith(
      "tok",
      derived.maxRecipients,
      "aud-1",
      envelope,
    );
  });
});

describe("broadcast error classification", () => {
  it("treats structured cap/state errors as non-transient, including audience_limit 429", () => {
    const structured: Array<[string, number]> = [
      ["invalid_request", 400],
      ["capability_scope", 403],
      ["recipient_limit", 400],
      ["audience_limit", 429],
      ["invalid_state", 409],
      ["idempotency_conflict", 409],
      ["idempotency_expired", 410],
      ["no_recipients", 400],
      ["not_found", 404],
      ["thread_participant_limit", 400],
    ];
    for (const [code, status] of structured) {
      expect(isTransientBroadcastError(serviceError(code, status)), code).toBe(false);
    }
    expect(isTransientBroadcastError(new Error("boom"))).toBe(false);
  });

  it("treats transport, 429 rate-limit/backlog, 5xx, and auth availability as transient", () => {
    const transient: MessageServiceError[] = [
      serviceError("timeout", 0),
      serviceError("rate_limited", 429),
      serviceError("fanout_backlog_full", 429),
      serviceError("fanout_capacity_exhausted", 503),
      serviceError("unavailable", 503),
      serviceError("invalid_response", 200),
      serviceError("auth_unavailable", 503, "auth"),
    ];
    for (const error of transient) {
      expect(isTransientBroadcastError(error), error.code).toBe(true);
    }
  });

  it("identifies not-found and invalid-state errors", () => {
    expect(isNotFoundError(serviceError("not_found", 404))).toBe(true);
    expect(isNotFoundError(serviceError("other", 404))).toBe(true);
    expect(isNotFoundError(serviceError("not_found", 200))).toBe(true);
    expect(isNotFoundError(serviceError("other", 400))).toBe(false);
    expect(isNotFoundError(new Error("x"))).toBe(false);
    expect(isInvalidStateError(serviceError("invalid_state", 409))).toBe(true);
    expect(isInvalidStateError(serviceError("other", 409))).toBe(false);
  });
});

describe("audience fetch and delete classification", () => {
  it("fetches audiences and classifies not-found versus failures", async () => {
    mockGet.mockResolvedValueOnce(explicitCollecting);
    expect(await fetchBroadcastAudience(context, "aud-1")).toEqual({
      kind: "found",
      audience: explicitCollecting,
    });

    mockGet.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await fetchBroadcastAudience(context, "aud-1")).toEqual({ kind: "not_found" });

    const failure = serviceError("unavailable", 503);
    mockGet.mockRejectedValueOnce(failure);
    expect(await fetchBroadcastAudience(context, "aud-1")).toEqual({
      kind: "failed",
      error: failure,
    });
    expect(mockGet).toHaveBeenCalledWith("session-token", 1_000, "aud-1");
  });

  it("deletes audiences, reconciles invalid_state to sent, and retains transient failures", async () => {
    mockDelete.mockResolvedValueOnce({ success: true });
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({ kind: "deleted" });

    mockDelete.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({ kind: "not_found" });

    mockDelete.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGet.mockResolvedValueOnce(explicitSent);
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({
      kind: "sent",
      audience: explicitSent,
    });

    mockDelete.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGet.mockRejectedValueOnce(serviceError("not_found", 404));
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({ kind: "not_found" });

    const invalidState = serviceError("invalid_state", 409);
    mockDelete.mockRejectedValueOnce(invalidState);
    mockGet.mockResolvedValueOnce({ ...explicitCollecting, state: "sealed", targetCount: 0, sealedAt: NOW });
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({
      kind: "failed",
      error: invalidState,
    });

    const lookupFailure = serviceError("unavailable", 503);
    mockDelete.mockRejectedValueOnce(invalidState);
    mockGet.mockRejectedValueOnce(lookupFailure);
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({
      kind: "failed",
      error: lookupFailure,
    });

    const transient = serviceError("unavailable", 503);
    mockDelete.mockRejectedValueOnce(transient);
    expect(await deleteBroadcastAudience(context, "aud-1")).toEqual({
      kind: "failed",
      error: transient,
    });
  });
});

describe("terminal broadcast cleanup and sweep", () => {
  it("clears audienceId when no id is stored or DELETE succeeds/404s", async () => {
    const record = storedRecord(ID_1, { status: "stopped", audienceId: "aud-1" });

    mockDelete.mockResolvedValueOnce({ success: true });
    const cleared = await cleanupTerminalBroadcastRecord(context, record, NOW + 1);
    expect(cleared.kind).toBe("cleared");
    expect(cleared.record).not.toHaveProperty("audienceId");
    expect(cleared.record?.status).toBe("stopped");
    expect(readStored(ID_1)?.audienceId).toBeUndefined();

    const notFoundRecord = storedRecord(ID_2, {
      status: "no_recipients",
      audienceId: "aud-2",
    });
    mockDelete.mockRejectedValueOnce(serviceError("not_found", 404));
    const clearedNotFound = await cleanupTerminalBroadcastRecord(context, notFoundRecord, NOW + 2);
    expect(clearedNotFound.kind).toBe("cleared");
    expect(readStored(ID_2)?.audienceId).toBeUndefined();

    const noAudience = storedRecord(ID_3, { status: "abandoned" });
    const untouched = await cleanupTerminalBroadcastRecord(context, noAudience, NOW + 3);
    expect(untouched.kind).toBe("cleared");
    expect(untouched.record?.status).toBe("abandoned");
    expect(mockDelete).toHaveBeenCalledTimes(2);
  });

  it("reconciles invalid_state to sent with or without messageId", async () => {
    const record = storedRecord(ID_1, {
      status: "stopped",
      audienceId: "aud-1",
      entryCount: 2,
      lastError: "old error",
    });

    mockDelete.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGet.mockResolvedValueOnce(explicitSent);
    const reconciled = await cleanupTerminalBroadcastRecord(context, record, NOW + 1);
    expect(reconciled.kind).toBe("sent");
    expect(readStored(ID_1)).toMatchObject({
      status: "sent",
      messageId: "message-1",
    });
    expect(readStored(ID_1)?.audienceId).toBeUndefined();
    expect(readStored(ID_1)?.lastError).toBeUndefined();

    const recordWithoutMessage = storedRecord(ID_2, {
      status: "abandoned",
      audienceId: "aud-2",
    });
    const sentWithoutMessage = { ...explicitSent };
    delete sentWithoutMessage.messageId;
    mockDelete.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGet.mockResolvedValueOnce(sentWithoutMessage);
    const reconciledWithoutMessage = await cleanupTerminalBroadcastRecord(
      context,
      recordWithoutMessage,
      NOW + 2,
    );
    expect(reconciledWithoutMessage.kind).toBe("sent");
    expect(readStored(ID_2)?.status).toBe("sent");
    expect(readStored(ID_2)?.messageId).toBeUndefined();
  });

  it("retains audienceId on transient DELETE failure", async () => {
    const record = storedRecord(ID_1, { status: "no_recipients", audienceId: "aud-1" });
    const failure = serviceError("unavailable", 503);
    mockDelete.mockRejectedValueOnce(failure);
    const retained = await cleanupTerminalBroadcastRecord(context, record, NOW + 1);
    expect(retained).toMatchObject({ kind: "retained", error: failure });
    expect(readStored(ID_1)?.audienceId).toBe("aud-1");
  });

  it("sweeps terminal non-sent records only, counts outcomes, and stops on failure", async () => {
    storedRecord(ID_1, { status: "stopped", audienceId: "aud-1", createdAt: NOW + 3, updatedAt: NOW + 3 });
    storedRecord(ID_2, { status: "no_recipients", audienceId: "aud-2", createdAt: NOW + 2, updatedAt: NOW + 2 });
    storedRecord(ID_3, { status: "scanning", audienceId: "aud-3", createdAt: NOW + 1, updatedAt: NOW + 1 });
    storedRecord(ID_4, { status: "sent", audienceId: "aud-4", createdAt: NOW, updatedAt: NOW });

    mockDelete.mockResolvedValueOnce({ success: true });
    mockDelete.mockRejectedValueOnce(serviceError("invalid_state", 409));
    mockGet.mockResolvedValueOnce(explicitSent);

    const result = await sweepTerminalBroadcastAudiences(context, NOW + 5);
    expect(result).toEqual({ ok: true, cleared: 1, reconciledSent: 1 });
    expect(mockDelete).toHaveBeenCalledTimes(2);
    expect(mockDelete).toHaveBeenNthCalledWith(1, "session-token", 1_000, "aud-1");
    expect(mockDelete).toHaveBeenNthCalledWith(2, "session-token", 1_000, "aud-2");
    expect(readStored(ID_1)?.audienceId).toBeUndefined();
    expect(readStored(ID_2)).toMatchObject({ status: "sent", messageId: "message-1" });
    expect(readStored(ID_3)?.audienceId).toBe("aud-3");
    expect(readStored(ID_4)?.audienceId).toBe("aud-4");

    state.clear();
    storedRecord(ID_1, { status: "stopped", audienceId: "aud-1", createdAt: NOW + 2, updatedAt: NOW + 2 });
    storedRecord(ID_2, { status: "abandoned", audienceId: "aud-2", createdAt: NOW + 1, updatedAt: NOW + 1 });
    const failure = serviceError("unavailable", 503);
    mockDelete.mockReset();
    mockGet.mockReset();
    mockDelete.mockRejectedValueOnce(failure);
    const failed = await sweepTerminalBroadcastAudiences(context, NOW + 5);
    expect(failed).toEqual({ ok: false, error: failure });
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(readStored(ID_1)?.audienceId).toBe("aud-1");
    expect(readStored(ID_2)?.audienceId).toBe("aud-2");
  });

  it("rejects a mismatched record defensively without calling DELETE or mutating it", async () => {
    const record = storedRecord(ID_1, {
      status: "stopped",
      audienceId: "aud-1",
      excludeAuthSub: "sub-other-admin",
    });
    const retained = await cleanupTerminalBroadcastRecord(context, record, NOW + 1);
    expect(retained.kind).toBe("retained");
    if (retained.kind === "retained") {
      expect(retained.error).toBeInstanceOf(Error);
      expect((retained.error as Error).message).toContain("another admin");
    }
    expect(mockDelete).not.toHaveBeenCalled();
    expect(readStored(ID_1)?.audienceId).toBe("aud-1");
    expect(readStored(ID_1)?.status).toBe("stopped");
  });

  it("scopes the sweep to the current owner and leaves another owner's record intact", async () => {
    storedRecord(ID_1, {
      status: "stopped",
      audienceId: "aud-owned",
      excludeAuthSub: "sub-admin",
      createdAt: NOW + 2,
      updatedAt: NOW + 2,
    });
    storedRecord(ID_2, {
      status: "stopped",
      audienceId: "aud-other",
      excludeAuthSub: "sub-other-admin",
      createdAt: NOW + 1,
      updatedAt: NOW + 1,
    });
    mockDelete.mockResolvedValueOnce({ success: true });

    const result = await sweepTerminalBroadcastAudiences(context, NOW + 5);
    expect(result).toEqual({ ok: true, cleared: 1, reconciledSent: 0 });
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith("session-token", 1_000, "aud-owned");
    expect(readStored(ID_1)?.audienceId).toBeUndefined();
    expect(readStored(ID_2)?.audienceId).toBe("aud-other");
    expect(readStored(ID_2)?.status).toBe("stopped");
  });

  it("reconciles sent records and returns null when the record is gone", () => {
    storedRecord(ID_1, { status: "stopped", audienceId: "aud-1", lastError: "old" });
    const updated = reconcileBroadcastSent(ID_1, explicitSent, NOW + 1);
    expect(updated).toMatchObject({ status: "sent", messageId: "message-1" });
    expect(updated).not.toHaveProperty("audienceId");
    expect(updated).not.toHaveProperty("lastError");

    const sentWithoutMessage = { ...explicitSent };
    delete sentWithoutMessage.messageId;
    storedRecord(ID_2, { status: "stopped", audienceId: "aud-2" });
    const updatedWithoutMessage = reconcileBroadcastSent(ID_2, sentWithoutMessage, NOW + 2);
    expect(updatedWithoutMessage?.status).toBe("sent");
    expect(updatedWithoutMessage).not.toHaveProperty("messageId");

    expect(reconcileBroadcastSent(ID_3, explicitSent, NOW + 3)).toBeNull();
    expect(state.has(MESSAGE_BROADCASTS_CONFIG_KEY)).toBe(true);
  });
});
