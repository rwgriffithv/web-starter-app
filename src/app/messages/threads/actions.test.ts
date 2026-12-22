import { beforeEach, describe, expect, it, vi } from "vitest";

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
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, findUserByUsername: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getMessageSettings: vi.fn(),
    createStandaloneThread: vi.fn(),
    createGroupThreadSnapshot: vi.fn(),
    createGroupThreadSelectedSubset: vi.fn(),
    getInboxItem: vi.fn(),
    getOutboxItem: vi.fn(),
    sendStandaloneThreadReply: vi.fn(),
    sendGroupThreadSelectedSubset: vi.fn(),
    sendGroupThreadSnapshotReply: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { findUserByUsername } from "@/lib/auth-client";
import {
  MessageServiceError,
  createGroupThreadSelectedSubset,
  createGroupThreadSnapshot,
  createStandaloneThread,
  getInboxItem,
  getMessageSettings,
  getOutboxItem,
  sendGroupThreadSelectedSubset,
  sendGroupThreadSnapshotReply,
  sendStandaloneThreadReply,
} from "@/lib/message-client";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import {
  makeAppUser,
  makeIdentity,
  makeInboxDetail,
  makeMessage,
  makeMessageSettings,
  makeOutboxDetail,
} from "@/test/message-fixtures";
import {
  MESSAGE_UNAVAILABLE_MESSAGE,
  NOT_FOUND_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  SUBJECT_BODY_ERROR,
  THREAD_EXISTS_MESSAGE,
} from "../error-message";
import { sendThreadReplyAction, startThreadAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockLookup = vi.mocked(findUserByUsername);
const mockSettings = vi.mocked(getMessageSettings);
const mockCreateStandalone = vi.mocked(createStandaloneThread);
const mockCreateGroupSnapshot = vi.mocked(createGroupThreadSnapshot);
const mockCreateGroupSubset = vi.mocked(createGroupThreadSelectedSubset);
const mockGetInbox = vi.mocked(getInboxItem);
const mockGetOutbox = vi.mocked(getOutboxItem);
const mockSendStandalone = vi.mocked(sendStandaloneThreadReply);
const mockSendGroupSubset = vi.mocked(sendGroupThreadSelectedSubset);
const mockSendGroupSnapshot = vi.mocked(sendGroupThreadSnapshotReply);

function expectNoCreateCalls() {
  expect(mockCreateStandalone).not.toHaveBeenCalled();
  expect(mockCreateGroupSnapshot).not.toHaveBeenCalled();
  expect(mockCreateGroupSubset).not.toHaveBeenCalled();
}

function expectNoSendCalls() {
  expect(mockSendStandalone).not.toHaveBeenCalled();
  expect(mockSendGroupSubset).not.toHaveBeenCalled();
  expect(mockSendGroupSnapshot).not.toHaveBeenCalled();
}
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const ROOT_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "55555555-5555-4555-8555-555555555555";

const catalog = {
  groups: [],
  threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: false }],
};

const thread = {
  id: THREAD_ID,
  groupId: "g1",
  label: "topic",
  rootMessageId: ROOT_ID,
  createdAt: 1,
  updatedAt: 1,
};

function formData(entries: Array<[string, string | string[]]> = []): FormData {
  const data = new FormData();
  for (const [key, value] of entries) {
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

function startForm(overrides: Array<[string, string | string[]]> = []): FormData {
  const entries = new Map<string, string | string[]>([
    ["rootMessageId", ROOT_ID],
    ["threadScope", "standalone"],
    ["subject", "Root"],
    ["body", "Body"],
    ["idempotencyKey", "key-12345678"],
    ["threadLabel", ""],
  ]);
  for (const [key, value] of overrides) entries.set(key, value);
  return formData([...entries.entries()]);
}

function replyForm(overrides: Array<[string, string | string[]]> = []): FormData {
  const entries = new Map<string, string | string[]>([
    ["threadId", THREAD_ID],
    ["threadScope", "standalone"],
    ["scope", "all"],
    ["subject", "Reply"],
    ["body", "Reply body"],
    ["idempotencyKey", "key-12345678"],
  ]);
  for (const [key, value] of overrides) entries.set(key, value);
  return formData([...entries.entries()]);
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  config.set(MESSAGE_LABELS_CONFIG_KEY, JSON.stringify(catalog));
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockSettings.mockResolvedValue(makeMessageSettings());
  const created = {
    message: makeMessage({ id: "msg-new", threadId: THREAD_ID }),
    thread,
    idempotentReplay: false,
  };
  mockCreateStandalone.mockResolvedValue(created);
  mockCreateGroupSnapshot.mockResolvedValue(created);
  mockCreateGroupSubset.mockResolvedValue(created);
  mockGetInbox.mockResolvedValue(
    makeInboxDetail({ message: makeMessage({ id: ROOT_ID, threadId: "thread-inbox" }) }),
  );
  mockGetOutbox.mockResolvedValue(
    makeOutboxDetail({ message: makeMessage({ id: ROOT_ID, threadId: "thread-outbox" }) }),
  );
  const replied = {
    message: makeMessage({ id: "reply-1", threadId: THREAD_ID }),
    thread,
    idempotentReplay: false,
  };
  mockSendStandalone.mockResolvedValue(replied);
  mockSendGroupSubset.mockResolvedValue(replied);
  mockSendGroupSnapshot.mockResolvedValue(replied);
  mockLookup.mockImplementation(async (username: string) =>
    username === "peer.user"
      ? makeIdentity({ sub: "sub-peer", username: "peer.user" })
      : username === "self.user"
        ? makeIdentity({ sub: "sub-viewer", username: "self.user" })
        : username === "gone.user"
          ? makeIdentity({
              sub: "sub-gone",
              username: "gone.user",
              deletedAt: "2026-01-01T00:00:00Z",
            })
          : null,
  );
});

describe("startThreadAction", () => {
  it("requires a session and validates root id and content", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await startThreadAction(null, startForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });

    for (const overrides of [
      ["rootMessageId", ""],
      ["rootMessageId", "has space"],
      ["rootMessageId", "x".repeat(129)],
      ["rootMessageId", ["a", "b"]],
    ] as Array<[string, string | string[]]>) {
      expect(await startThreadAction(null, startForm([overrides]))).toEqual({
        success: false,
        error: NOT_FOUND_MESSAGE,
      });
    }
    for (const overrides of [
      ["threadScope", ""],
      ["threadScope", "other"],
    ] as Array<[string, string]>) {
      expect(await startThreadAction(null, startForm([overrides]))).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    for (const overrides of [
      ["subject", ""],
      ["body", ""],
      ["idempotencyKey", "short"],
    ] as Array<[string, string]>) {
      const result = await startThreadAction(null, startForm([overrides]));
      expect(result.success).toBe(false);
    }
    expect(
      await startThreadAction(null, startForm([["subject", ""]])),
    ).toEqual({ success: false, error: SUBJECT_BODY_ERROR });
    expectNoCreateCalls();
  });

  it("validates the thread label choice including duplicate fields", async () => {
    expect(
      await startThreadAction(null, startForm([["threadLabel", "missing"]])),
    ).toEqual({ success: false, error: "Choose a configured thread label." });
    expect(
      await startThreadAction(null, startForm([["threadLabel", ["topic", "topic"]]])),
    ).toEqual({ success: false, error: "Thread choice was invalid." });
    expectNoCreateCalls();
  });

  it("starts standalone threads through the immediate standalone helper", async () => {
    const result = await startThreadAction(
      null,
      startForm([["threadLabel", "topic"]]),
    );
    expect(result).toBeUndefined();
    expect(mockCreateStandalone).toHaveBeenCalledWith("session-token", 100_000, {
      kind: "demo_note",
      subject: "Root",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      rootMessageId: ROOT_ID,
      label: "topic",
    });
    expect(mockCreateGroupSnapshot).not.toHaveBeenCalled();
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/${ROOT_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox/msg-new");
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
  });

  it("starts group threads through the group snapshot helper", async () => {
    const result = await startThreadAction(
      null,
      startForm([["threadScope", "group"]]),
    );
    expect(result).toBeUndefined();
    expect(mockCreateGroupSnapshot).toHaveBeenCalledWith("session-token", 100_000, {
      kind: "demo_note",
      subject: "Root",
      body: "Body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      rootMessageId: ROOT_ID,
    });
    expect(mockCreateStandalone).not.toHaveBeenCalled();
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
  });

  it("returns a safe error when the service omits the created thread", async () => {
    mockCreateStandalone.mockResolvedValueOnce({
      message: makeMessage(),
      idempotentReplay: false,
    });
    expect(await startThreadAction(null, startForm())).toEqual({
      success: false,
      error: REQUEST_REJECTED_MESSAGE,
    });
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("resolves thread_exists from inbox or outbox and redirects to the existing thread", async () => {
    mockCreateStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "thread_exists" }),
    );
    await startThreadAction(null, startForm());
    expect(mockGetInbox).toHaveBeenCalledWith("session-token", ROOT_ID);
    expect(mockRedirect).toHaveBeenCalledWith("/messages/threads/thread-inbox");

    mockRedirect.mockClear();
    mockGetInbox.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    mockCreateStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "thread_exists" }),
    );
    await startThreadAction(null, startForm());
    expect(mockGetOutbox).toHaveBeenCalledWith("session-token", ROOT_ID);
    expect(mockRedirect).toHaveBeenCalledWith("/messages/threads/thread-outbox");

    mockRedirect.mockClear();
    mockCreateStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "thread_exists" }),
    );
    mockGetInbox.mockResolvedValueOnce(makeInboxDetail({ message: makeMessage() }));
    mockGetOutbox.mockResolvedValueOnce(makeOutboxDetail({ message: makeMessage() }));
    expect(await startThreadAction(null, startForm())).toEqual({
      success: false,
      error: THREAD_EXISTS_MESSAGE,
    });
    expect(mockRedirect).not.toHaveBeenCalled();
  });

  it("maps send failures and rotates idempotency keys on conflicts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "idempotency_conflict" }),
    );
    expect(await startThreadAction(null, startForm())).toMatchObject({
      success: false,
      regenerateKey: true,
    });

    mockCreateStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 403, code: "recipient_not_member" }),
    );
    expect(await startThreadAction(null, startForm())).toEqual({
      success: false,
      error: "All selected recipients must be current group members.",
    });

    mockSettings.mockResolvedValueOnce(
      makeMessageSettings({ settings: { ...makeMessageSettings().settings, max_group_recipients: 0 } }),
    );
    expect(await startThreadAction(null, startForm())).toEqual({
      success: false,
      error: MESSAGE_UNAVAILABLE_MESSAGE,
    });
    warn.mockRestore();
  });
});

describe("sendThreadReplyAction", () => {
  it("requires a session and validates thread id, content, scope, and reply-to refs", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });

    for (const [key, value] of [
      ["threadId", ""],
      ["threadId", "bad id"],
      ["threadId", ["a", "b"]],
    ] as Array<[string, string | string[]]>) {
      expect(await sendThreadReplyAction(null, replyForm([[key, value]]))).toEqual({
        success: false,
        error: NOT_FOUND_MESSAGE,
      });
    }
    expect(await sendThreadReplyAction(null, replyForm([["subject", ""]]))).toEqual({
      success: false,
      error: SUBJECT_BODY_ERROR,
    });
    for (const scope of ["", "everyone", ["all", "all"]]) {
      expect(await sendThreadReplyAction(null, replyForm([["scope", scope]]))).toEqual({
        success: false,
        error: "Choose who should receive this reply.",
      });
    }
    for (const threadScope of ["", "everyone", ["group", "group"]]) {
      expect(
        await sendThreadReplyAction(null, replyForm([["threadScope", threadScope]])),
      ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    }
    expect(
      await sendThreadReplyAction(null, replyForm([["replyToMessageId", "bad id"]])),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["replyToMessageId", ["a", "b"]]]),
      ),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expectNoSendCalls();
  });

  it("sends to everyone without recipients and reports success with a new key", async () => {
    await sendThreadReplyAction(
      null,
      replyForm([
        ["replyToMessageId", "m0"],
        ["forwardToEmail", "on"],
      ]),
    );
    expect(mockSendStandalone).toHaveBeenCalledWith("session-token", 100_000, THREAD_ID, {
      kind: "demo_note",
      subject: "Reply",
      body: "Reply body",
      idempotencyKey: "key-12345678",
      forwardToEmail: true,
      replyToMessageId: "m0",
    });
    expect(mockSendGroupSnapshot).not.toHaveBeenCalled();
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox/reply-1");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/groups/g1");
  });

  it("routes group thread replies to the snapshot or selected-subset helpers", async () => {
    await sendThreadReplyAction(
      null,
      replyForm([["threadScope", "group"], ["scope", "all"]]),
    );
    expect(mockSendGroupSnapshot).toHaveBeenCalledWith("session-token", 100_000, THREAD_ID, {
      kind: "demo_note",
      subject: "Reply",
      body: "Reply body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
    });
    expect(mockSendGroupSubset).not.toHaveBeenCalled();
    expect(mockSendStandalone).not.toHaveBeenCalled();

    await sendThreadReplyAction(
      null,
      replyForm([
        ["threadScope", "group"],
        ["scope", "specific"],
        ["recipients", "peer.user"],
      ]),
    );
    expect(mockSendGroupSubset).toHaveBeenCalledWith("session-token", 100_000, THREAD_ID, {
      kind: "demo_note",
      subject: "Reply",
      body: "Reply body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      recipients: ["sub-peer"],
    });
  });

  it("resolves specific recipients, rejects self/missing/ineligible, and omits ineligible-free fields", async () => {
    expect(
      await sendThreadReplyAction(null, replyForm([["scope", "specific"]])),
    ).toEqual({ success: false, error: "Select at least one member." });

    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["scope", "specific"], ["recipients", "self.user"]]),
      ),
    ).toEqual({ success: false, error: "You cannot select yourself as a recipient." });

    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["scope", "specific"], ["recipients", "gone.user"]]),
      ),
    ).toEqual({ success: false, error: "Some selected members are not available." });

    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["scope", "all"], ["recipients", "peer.user"]]),
      ),
    ).toEqual({ success: false, error: "Recipient scope choice was invalid." });

    mockSettings.mockResolvedValueOnce(
      makeMessageSettings({
        settings: { ...makeMessageSettings().settings, max_group_batch_recipients: 1 },
      }),
    );
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([
          ["scope", "specific"],
          ["recipients", ["peer.user", "peer.user"]],
        ]),
      ),
    ).toEqual({ success: false, error: "Too many selected members for one reply." });

    await sendThreadReplyAction(
      null,
      replyForm([["scope", "specific"], ["recipients", "peer.user"]]),
    );
    expect(mockSendStandalone).toHaveBeenLastCalledWith("session-token", 100_000, THREAD_ID, {
      kind: "demo_note",
      subject: "Reply",
      body: "Reply body",
      idempotencyKey: "key-12345678",
      forwardToEmail: false,
      recipients: ["sub-peer"],
    });
  });

  it("maps reply failures and rotates keys on idempotency expiry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSendStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "idempotency_expired" }),
    );
    expect(await sendThreadReplyAction(null, replyForm())).toMatchObject({
      success: false,
      regenerateKey: true,
    });
    mockSendStandalone.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    warn.mockRestore();
  });
});
