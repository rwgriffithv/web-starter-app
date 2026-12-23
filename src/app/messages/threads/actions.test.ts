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
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    createThread: vi.fn(),
    getGroup: vi.fn(),
    getInboxItem: vi.fn(),
    getMessageSettings: vi.fn(),
    getOutboxItem: vi.fn(),
    getThread: vi.fn(),
    listGroupMessages: vi.fn(),
    sendThreadReply: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, getCryptoGroupWrapCoverage: vi.fn() };
});
vi.mock("@/lib/message-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-server")>();
  return {
    ...actual,
    composeServerEnvelope: vi.fn(),
    listAllGroupMembers: vi.fn(),
    reservePreparedMessage: vi.fn(),
    senderNameForUser: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  createThread,
  getGroup,
  getInboxItem,
  getMessageSettings,
  getOutboxItem,
  getThread,
  listGroupMessages,
  sendThreadReply,
  type MessageGroup,
} from "@/lib/message-client";
import { getCryptoGroupWrapCoverage } from "@/lib/message-crypto-store";
import {
  composeServerEnvelope,
  listAllGroupMembers,
  reservePreparedMessage,
  senderNameForUser,
} from "@/lib/message-server";
import {
  MESSAGE_E2EE_SUITE,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  encodeContentEnvelope,
} from "@/lib/message-crypto-protocol";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import {
  makeAppUser,
  makeInboxDetail,
  makeMessage,
  makeMessageSettings,
  makeOutboxDetail,
} from "@/test/message-fixtures";
import {
  CONTENT_PROTECTION_MISMATCH_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  THREAD_EXISTS_MESSAGE,
} from "../error-message";
import { CONVERSATION_SUBJECT_BODY_ERROR } from "../conversation-form";
import { createThreadAction, sendThreadReplyAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockCreateThread = vi.mocked(createThread);
const mockGetGroup = vi.mocked(getGroup);
const mockGetInbox = vi.mocked(getInboxItem);
const mockGetOutbox = vi.mocked(getOutboxItem);
const mockGetThread = vi.mocked(getThread);
const mockListGroupMessages = vi.mocked(listGroupMessages);
const mockSendThreadReply = vi.mocked(sendThreadReply);
const mockGetSettings = vi.mocked(getMessageSettings);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockCompose = vi.mocked(composeServerEnvelope);
const mockListMembers = vi.mocked(listAllGroupMembers);
const mockReserve = vi.mocked(reservePreparedMessage);
const mockSenderName = vi.mocked(senderNameForUser);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const ROOT_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "55555555-5555-4555-8555-555555555555";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const ENVELOPE = buildPlaintextEnvelope({
  kind: "demo_note",
  subject: "Root",
  body: "Body",
});
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array([1, 2, 3]),
  }),
);

const thread = {
  id: THREAD_ID,
  groupId: GROUP_ID,
  label: "topic",
  rootMessageId: ROOT_ID,
  contentProtection: "managed" as const,
  createdAt: 1,
  updatedAt: 1,
};

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room",
    displayName: "Team Room",
    contentProtection: "managed",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    membershipVersion: 1,
    role: "member",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function formData(entries: Array<[string, string | string[]]> = []): FormData {
  const data = new FormData();
  for (const [key, value] of entries) {
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

function createForm(overrides: Array<[string, string | string[]]> = []): FormData {
  const entries = new Map<string, string | string[]>([
    ["rootMessageId", ROOT_ID],
    ["surface", "conversation"],
    ["reference", GROUP_ID],
    ["subject", "Root"],
    ["body", "Body"],
    ["contentProtection", "managed"],
    ["idempotencyKey", "key-12345678"],
  ]);
  for (const [key, value] of overrides) entries.set(key, value);
  return formData([...entries.entries()]);
}

function replyForm(overrides: Array<[string, string | string[]]> = []): FormData {
  const entries = new Map<string, string | string[]>([
    ["threadId", THREAD_ID],
    ["subject", "Reply"],
    ["body", "Reply body"],
    ["contentProtection", "managed"],
    ["idempotencyKey", "key-12345678"],
  ]);
  for (const [key, value] of overrides) entries.set(key, value);
  return formData([...entries.entries()]);
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  config.set(
    MESSAGE_LABELS_CONFIG_KEY,
    JSON.stringify({
      groups: [],
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: false }],
    }),
  );
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockGetSettings.mockResolvedValue(makeMessageSettings());
  mockSenderName.mockReturnValue("Viewer");
  mockCompose.mockResolvedValue(ENVELOPE);
  mockReserve.mockImplementation(async (input) => ({
    ok: true,
    requestHash: "hash",
    envelopeInput: {
      idempotencyKey: input.idempotencyKey,
      contentProtection: input.contentProtection,
      contentEnvelope: input.contentEnvelope,
      ...(input.notificationPath === undefined
        ? {}
        : { notificationPath: input.notificationPath }),
    },
  }));
  mockCoverage.mockReturnValue({
    complete: true,
    present: 1,
    required: 1,
    missingCount: 0,
    staleCount: 0,
  });
  mockListMembers.mockResolvedValue(["sub-viewer", "sub-peer"]);
  mockRedirect.mockImplementation(() => {
    const error = new Error("NEXT_REDIRECT") as Error & { digest?: string };
    error.digest = "NEXT_REDIRECT;replace;/messages/threads/thread";
    throw error;
  });
  mockCreateThread.mockResolvedValue({
    message: makeMessage({ id: "msg-new", threadId: THREAD_ID }),
    thread,
    idempotentReplay: false,
  });
  mockSendThreadReply.mockResolvedValue({
    message: makeMessage({ id: "reply-1", threadId: THREAD_ID }),
    thread,
    idempotentReplay: false,
  });
  mockGetGroup.mockResolvedValue({ group: group() });
  mockGetThread.mockResolvedValue({ thread, callerIsParticipant: true });
  mockListGroupMessages.mockResolvedValue({
    messages: [
      {
        message: makeMessage({ id: ROOT_ID, groupId: GROUP_ID, contentProtection: "managed" }),
      },
    ],
  });
  mockGetInbox.mockResolvedValue(
    makeInboxDetail({
      message: makeMessage({ id: ROOT_ID, contentProtection: "managed" }),
    }),
  );
  mockGetOutbox.mockResolvedValue(
    makeOutboxDetail({
      message: makeMessage({ id: ROOT_ID, contentProtection: "managed" }),
    }),
  );
});

describe("createThreadAction", () => {
  it("requires a session and rejects legacy or malformed input", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    for (const field of ["forwardToEmail", "notifyByEmail", "threadLabel", "threadScope"]) {
      expect(await createThreadAction(null, createForm([[field, "on"]]))).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    for (const [key, value] of [
      ["rootMessageId", ""],
      ["rootMessageId", ["a", "b"]],
      ["surface", "other"],
      ["reference", ""],
    ] as Array<[string, string | string[]]>) {
      expect(await createThreadAction(null, createForm([[key, value]]))).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    expect(await createThreadAction(null, createForm([["label", "missing"]]))).toEqual({
      success: false,
      error: "Choose a configured thread label.",
    });
    expect(
      await createThreadAction(null, createForm([["subject", ""]])),
    ).toEqual({ success: false, error: CONVERSATION_SUBJECT_BODY_ERROR });
    expect(mockCreateThread).not.toHaveBeenCalled();
  });

  it("creates a group-bound thread from a conversation root", async () => {
    await expect(
      createThreadAction(
        null,
        createForm([
          ["label", "topic"],
          ["replyToMessageId", "m0"],
        ]),
      ),
    ).rejects.toThrow();
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "member", GROUP_ID);
    expect(mockListGroupMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      includeContent: true,
    });
    expect(mockCompose).toHaveBeenCalledWith({
      protection: "managed",
      payload: { kind: "demo_note", subject: "Root", body: "Body" },
      groupId: GROUP_ID,
      rootMessageId: ROOT_ID,
    });
    expect(mockReserve).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      route: "message.thread.create",
      idempotencyKey: "key-12345678",
      contentProtection: "managed",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/conversations/${GROUP_ID}`,
      hash: {
        groupId: GROUP_ID,
        rootMessageId: ROOT_ID,
        replyToMessageId: "m0",
      },
    });
    expect(mockCreateThread).toHaveBeenCalledWith("session-token", 100000, {
      idempotencyKey: "key-12345678",
      contentProtection: "managed",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/conversations/${GROUP_ID}`,
      senderDisplayName: "Viewer",
      rootMessageId: ROOT_ID,
      label: "topic",
      replyToMessageId: "m0",
    });
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/conversations/${GROUP_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox");
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
  });

  it("creates standalone threads from inbox and outbox roots and rejects broadcasts", async () => {
    await expect(
      createThreadAction(
        null,
        createForm([
          ["surface", "inbox"],
          ["reference", "delivery-inbox"],
        ]),
      ),
    ).rejects.toThrow();
    expect(mockGetInbox).toHaveBeenCalledWith("session-token", "delivery-inbox");
    expect(mockCompose).toHaveBeenCalledWith({
      protection: "managed",
      payload: { kind: "demo_note", subject: "Root", body: "Body" },
      rootMessageId: ROOT_ID,
    });
    expect(mockCreateThread).toHaveBeenLastCalledWith("session-token", 100000, {
      idempotencyKey: "key-12345678",
      contentProtection: "managed",
      contentEnvelope: ENVELOPE,
      senderDisplayName: "Viewer",
      rootMessageId: ROOT_ID,
    });

    mockGetOutbox.mockResolvedValueOnce(
      makeOutboxDetail({
        message: makeMessage({ id: ROOT_ID, contentProtection: "plaintext" }),
      }),
    );
    await expect(
      createThreadAction(
        null,
        createForm([
          ["surface", "outbox"],
          ["reference", "message-outbox"],
          ["contentProtection", "plaintext"],
        ]),
      ),
    ).rejects.toThrow();
    expect(mockGetOutbox).toHaveBeenCalledWith("session-token", "message-outbox");

    mockGetOutbox.mockResolvedValueOnce(
      makeOutboxDetail({
        message: makeMessage({ id: ROOT_ID }),
        fanout: {
          state: "complete",
          audienceKind: "explicit",
          recipientLimit: 10,
          targetCount: 1,
          deliveredCount: 1,
          attempts: 1,
        },
      }),
    );
    expect(
      await createThreadAction(
        null,
        createForm([
          ["surface", "outbox"],
          ["reference", "message-outbox"],
        ]),
      ),
    ).toEqual({
      success: false,
      error: "Thread replies are not available for this broadcast message.",
    });
    expect(mockCreateThread).toHaveBeenCalledTimes(2);
  });

  it("validates root visibility, post policy, protection, and existing threads", async () => {
    expect(
      await createThreadAction(null, createForm([["contentProtection", "plaintext"]])),
    ).toEqual({ success: false, error: CONTENT_PROTECTION_MISMATCH_MESSAGE });

    mockGetGroup.mockResolvedValueOnce({ group: group({ deletedAt: 5 }) });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "This thread or its root message is no longer available.",
    });

    mockGetGroup.mockResolvedValueOnce({
      group: group({ role: "member", postPolicy: "owners" }),
    });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "You cannot post in this conversation.",
    });

    mockGetGroup.mockResolvedValueOnce({ group: group({ role: null }) });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "You cannot post in this conversation.",
    });

    mockListGroupMessages.mockResolvedValueOnce({ messages: [] });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "This thread or its root message is no longer available.",
    });

    mockListGroupMessages.mockResolvedValueOnce({
      messages: [{ message: makeMessage({ id: ROOT_ID, threadId: "existing" }) }],
    });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "This thread or its root message is no longer available.",
    });

    mockListGroupMessages.mockResolvedValueOnce({
      messages: [
        {
          message: makeMessage({ id: ROOT_ID }),
          thread: { id: THREAD_ID },
        },
      ],
    });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: THREAD_EXISTS_MESSAGE,
      threadId: THREAD_ID,
    });

    mockGetInbox.mockResolvedValueOnce(
      makeInboxDetail({
        message: makeMessage({ id: "different-id" }),
      }),
    );
    expect(
      await createThreadAction(
        null,
        createForm([
          ["surface", "inbox"],
          ["reference", "delivery-inbox"],
        ]),
      ),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(mockCreateThread).not.toHaveBeenCalled();
  });

  it("requires a valid E2EE envelope and complete wrap coverage for encrypted groups", async () => {
    mockGetGroup.mockResolvedValue({
      group: group({ contentProtection: "e2ee" }),
    });
    mockListGroupMessages.mockResolvedValue({
      messages: [
        { message: makeMessage({ id: ROOT_ID, groupId: GROUP_ID, contentProtection: "e2ee" }) },
      ],
    });
    const e2eeForm = createForm([
      ["contentProtection", "e2ee"],
      ["contentEnvelope", E2EE_ENVELOPE],
    ]);
    mockCoverage.mockReturnValue({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    expect(await createThreadAction(null, e2eeForm)).toEqual({
      success: false,
      error:
        "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.",
    });
    mockCoverage.mockReturnValue({
      complete: true,
      present: 2,
      required: 2,
      missingCount: 0,
      staleCount: 0,
    });
    await expect(createThreadAction(null, e2eeForm)).rejects.toThrow();
    expect(mockCompose).not.toHaveBeenCalled();
    expect(mockReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        contentProtection: "e2ee",
        contentEnvelope: E2EE_ENVELOPE,
      }),
    );
    expect(mockCreateThread).toHaveBeenCalledWith(
      "session-token",
      100000,
      expect.objectContaining({ contentProtection: "e2ee", contentEnvelope: E2EE_ENVELOPE }),
    );

    expect(
      await createThreadAction(null, createForm([["contentProtection", "e2ee"]])),
    ).toEqual({ success: false, error: "Encrypted thread reply needs an encrypted envelope." });
    expect(
      await createThreadAction(
        null,
        createForm([
          ["contentProtection", "e2ee"],
          ["contentEnvelope", "not-an-envelope"],
        ]),
      ),
    ).toEqual({ success: false, error: "The encrypted message envelope is invalid." });
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    mockListGroupMessages.mockResolvedValueOnce({
      messages: [
        {
          message: makeMessage({ id: ROOT_ID, groupId: GROUP_ID, contentProtection: "managed" }),
        },
      ],
    });
    expect(
      await createThreadAction(null, createForm([["contentEnvelope", E2EE_ENVELOPE]])),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
  });

  it("maps thread_exists, prepared conflicts, and runtime failures", async () => {
    mockGetGroup.mockResolvedValue({ group: group() });
    mockCreateThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "thread_exists" }),
    );
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: THREAD_EXISTS_MESSAGE,
    });

    mockCreateThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "thread_exists" }),
    );
    expect(
      await createThreadAction(
        null,
        createForm([
          ["surface", "inbox"],
          ["reference", "delivery-inbox"],
        ]),
      ),
    ).toEqual({ success: false, error: THREAD_EXISTS_MESSAGE });

    mockReserve.mockResolvedValueOnce({
      ok: false,
      code: "idempotency_conflict",
      message: "changed",
    });
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "changed",
      regenerateKey: true,
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockCreateThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    mockGetSettings.mockResolvedValueOnce(
      makeMessageSettings({
        settings: { ...makeMessageSettings().settings, max_group_recipients: 0 },
      }),
    );
    expect(await createThreadAction(null, createForm())).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    warn.mockRestore();
  });
});

describe("sendThreadReplyAction", () => {
  it("requires a session and validates form input", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(await sendThreadReplyAction(null, replyForm([["forwardToEmail", "on"]]))).toEqual({
      success: false,
      error: REQUEST_REJECTED_MESSAGE,
    });
    expect(await sendThreadReplyAction(null, replyForm([["threadId", ""]]))).toEqual({
      success: false,
      error: "Thread is required.",
    });
    expect(
      await sendThreadReplyAction(null, replyForm([["replyToMessageId", ["a", "b"]]])),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(
      await sendThreadReplyAction(null, replyForm([["subject", ""]])),
    ).toEqual({ success: false, error: CONVERSATION_SUBJECT_BODY_ERROR });
    expect(mockSendThreadReply).not.toHaveBeenCalled();
  });

  it("sends managed replies with notification path and optional reply context", async () => {
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["replyToMessageId", "m0"]]),
      ),
    ).toEqual({ success: true, message: "Reply sent." });
    expect(mockGetThread).toHaveBeenCalledWith("session-token", "member", THREAD_ID);
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "member", GROUP_ID);
    expect(mockCompose).toHaveBeenCalledWith({
      protection: "managed",
      payload: { kind: "demo_note", subject: "Reply", body: "Reply body" },
      groupId: GROUP_ID,
      rootMessageId: ROOT_ID,
    });
    expect(mockReserve).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      route: "message.thread.reply",
      idempotencyKey: "key-12345678",
      contentProtection: "managed",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/threads/${THREAD_ID}`,
      hash: {
        groupId: GROUP_ID,
        rootMessageId: ROOT_ID,
        threadId: THREAD_ID,
        replyToMessageId: "m0",
      },
    });
    expect(mockSendThreadReply).toHaveBeenCalledWith("session-token", 100000, THREAD_ID, {
      idempotencyKey: "key-12345678",
      contentProtection: "managed",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/threads/${THREAD_ID}`,
      senderDisplayName: "Viewer",
      replyToMessageId: "m0",
    });
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/threads/${THREAD_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/conversations/${GROUP_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox");
  });

  it("enforces group access, deleted groups, protection match, and E2EE wraps", async () => {
    mockGetGroup.mockResolvedValueOnce({ group: group({ deletedAt: 9 }) });
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: "This conversation has been deleted.",
    });
    mockGetGroup.mockResolvedValueOnce({
      group: group({ role: "member", postPolicy: "owners" }),
    });
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: "You cannot post in this conversation.",
    });
    mockGetGroup.mockResolvedValueOnce({ group: group({ role: null }) });
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: "You cannot post in this conversation.",
    });

    expect(
      await sendThreadReplyAction(null, replyForm([["contentProtection", "plaintext"]])),
    ).toEqual({ success: false, error: CONTENT_PROTECTION_MISMATCH_MESSAGE });

    mockGetThread.mockResolvedValue({
      thread: { ...thread, contentProtection: "e2ee" },
      callerIsParticipant: true,
    });
    mockGetGroup.mockResolvedValue({ group: group({ contentProtection: "e2ee" }) });
    const e2eeForm = replyForm([
      ["contentProtection", "e2ee"],
      ["contentEnvelope", E2EE_ENVELOPE],
    ]);
    mockCoverage.mockReturnValue({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    expect(await sendThreadReplyAction(null, e2eeForm)).toEqual({
      success: false,
      error:
        "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.",
    });
    mockCoverage.mockReturnValue({
      complete: true,
      present: 2,
      required: 2,
      missingCount: 0,
      staleCount: 0,
    });
    expect(await sendThreadReplyAction(null, e2eeForm)).toEqual({
      success: true,
      message: "Reply sent.",
    });
    expect(mockCompose).not.toHaveBeenCalled();
    expect(mockSendThreadReply).toHaveBeenCalledWith(
      "session-token",
      100000,
      THREAD_ID,
      expect.objectContaining({ contentProtection: "e2ee", contentEnvelope: E2EE_ENVELOPE }),
    );

    expect(
      await sendThreadReplyAction(null, replyForm([["contentProtection", "e2ee"]])),
    ).toEqual({ success: false, error: "Encrypted thread reply needs an encrypted envelope." });
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([
          ["contentProtection", "e2ee"],
          ["contentEnvelope", "bad"],
        ]),
      ),
    ).toEqual({ success: false, error: "The encrypted message envelope is invalid." });
    mockGetThread.mockResolvedValueOnce({ thread, callerIsParticipant: true });
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    expect(
      await sendThreadReplyAction(null, replyForm([["contentEnvelope", E2EE_ENVELOPE]])),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
  });

  it("supports standalone plaintext threads and maps failures", async () => {
    mockGetThread.mockResolvedValue({
      thread: {
        id: "t-standalone",
        rootMessageId: ROOT_ID,
        contentProtection: "plaintext",
        createdAt: 1,
        updatedAt: 1,
      },
      callerIsParticipant: true,
    });
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([
          ["threadId", "t-standalone"],
          ["contentProtection", "plaintext"],
        ]),
      ),
    ).toEqual({ success: true, message: "Reply sent." });
    expect(mockGetGroup).not.toHaveBeenCalled();
    expect(mockSendThreadReply).toHaveBeenLastCalledWith(
      "session-token",
      100000,
      "t-standalone",
      expect.objectContaining({
        contentProtection: "plaintext",
        notificationPath: "/messages/threads/t-standalone",
      }),
    );

    mockReserve.mockResolvedValueOnce({
      ok: false,
      code: "idempotency_conflict",
      message: "changed",
    });
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["contentProtection", "plaintext"]]),
      ),
    ).toEqual({
      success: false,
      error: "changed",
      regenerateKey: true,
    });

    mockGetThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(await sendThreadReplyAction(null, replyForm())).toEqual({
      success: false,
      error: "This thread or its root message is no longer available.",
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSendThreadReply.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "idempotency_expired" }),
    );
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["contentProtection", "plaintext"]]),
      ),
    ).toMatchObject({
      success: false,
      regenerateKey: true,
    });
    mockSendThreadReply.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(
      await sendThreadReplyAction(
        null,
        replyForm([["contentProtection", "plaintext"]]),
      ),
    ).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    warn.mockRestore();
  });
});
