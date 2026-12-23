import { cleanup, render, screen } from "@testing-library/react";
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
    getInboxItem: vi.fn(),
    getOutboxItem: vi.fn(),
    getThread: vi.fn(),
    listGroupMessages: vi.fn(),
    listThreadMessages: vi.fn(),
    listThreadParticipants: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return {
    ...actual,
    getCryptoGroupWrapCoverage: vi.fn(),
    getOwnCryptoGroupWrap: vi.fn(),
  };
});
vi.mock("@/lib/message-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-server")>();
  return {
    ...actual,
    getConversationForViewer: vi.fn(),
    listAllGroupMembers: vi.fn(),
  };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("../../crypto/secure-message-form", () => ({
  SecureMessageForm: (props: Record<string, unknown>) => (
    <div data-testid="secure-message-form" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../../crypto/e2ee-message-content", () => ({
  E2eeMessageContent: (props: Record<string, unknown>) => (
    <div data-testid="e2ee-message-content" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getInboxItem,
  getOutboxItem,
  getThread,
  listGroupMessages,
  listThreadMessages,
  listThreadParticipants,
  type Message,
  type MessageListItem,
} from "@/lib/message-client";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import type { MessageGroup, Thread } from "@/lib/message-client";
import {
  getConversationForViewer,
  listAllGroupMembers,
} from "@/lib/message-server";
import {
  MESSAGE_E2EE_SUITE,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  encodeContentEnvelope,
} from "@/lib/message-crypto-protocol";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { makeAppUser, makeDelivery, makeMessage, makeOutboxDetail } from "@/test/message-fixtures";
import { resolveUserLabels } from "../../labels";
import ThreadPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockThread = vi.mocked(getThread);
const mockMessages = vi.mocked(listThreadMessages);
const mockParticipants = vi.mocked(listThreadParticipants);
const mockGroupMessages = vi.mocked(listGroupMessages);
const mockOutbox = vi.mocked(getOutboxItem);
const mockInbox = vi.mocked(getInboxItem);
const mockLabels = vi.mocked(resolveUserLabels);
const mockAccess = vi.mocked(getConversationForViewer);
const mockListMembers = vi.mocked(listAllGroupMembers);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockOwnWrap = vi.mocked(getOwnCryptoGroupWrap);

const THREAD_ID = "55555555-5555-4555-8555-555555555555";
const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const ROOT_ID = "root-message-0001";
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array([9, 8, 7]),
  }),
);

function envelopeFor(subject: string, body: string) {
  return buildPlaintextEnvelope({ kind: "demo_note", subject, body });
}

function makeListItem(
  id: string,
  subject: string,
  overrides: Partial<Message> = {},
): MessageListItem {
  return {
    message: makeMessage({
      id,
      senderAuthSub: "sub-sender",
      contentProtection: "plaintext",
      contentEnvelope: envelopeFor(subject, `Body ${id}`),
      ...overrides,
    }),
    delivery: { ...makeDelivery({ id: `d-${id}` }), state: "unread" },
  };
}

function makeThread(overrides: Partial<Thread> = {}): Thread {
  return {
    id: THREAD_ID,
    label: "topic",
    rootMessageId: ROOT_ID,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room",
    displayName: "Team Room",
    contentProtection: "managed",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    memberCount: 3,
    membershipVersion: 1,
    role: "member",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function renderPage(query: Record<string, string | string[] | undefined> = {}) {
  return ThreadPage({
    params: Promise.resolve({ id: THREAD_ID }),
    searchParams: Promise.resolve(query),
  });
}

function formProps(): Record<string, unknown> {
  return JSON.parse(
    screen.getByTestId("secure-message-form").getAttribute("data-props") ?? "{}",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  config.clear();
  config.set(
    MESSAGE_LABELS_CONFIG_KEY,
    JSON.stringify({
      groups: [
        {
          label: "team",
          displayName: "Team Room",
          kind: "room",
          postPolicy: "members",
          memberVisibility: "members",
          createPolicy: "users",
          defaultForwardToEmail: false,
        },
      ],
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: true }],
    }),
  );
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockLabels.mockResolvedValue(
    new Map([
      ["sub-viewer", { label: "You", admin: false, canReply: true, username: "viewer" }],
      ["sub-peer", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
      ["sub-sender", { label: "Sender User", admin: true, canReply: true, username: "sender" }],
    ]),
  );
  mockThread.mockResolvedValue({ thread: makeThread(), callerIsParticipant: true });
  mockMessages.mockResolvedValue({
    messages: [
      makeListItem("reply-1", "Reply one", { replyToMessageId: "reply-0" }),
      makeListItem("reply-0", "Reply zero", { replyToMessageId: ROOT_ID }),
    ],
    nextCursor: "mnext",
  });
  mockParticipants.mockResolvedValue({
    participants: [
      { authSub: "sub-viewer", addedAt: 1_700_000_001 },
      { authSub: "sub-peer", addedAt: 1_700_000_002 },
    ],
  });
  mockOutbox.mockResolvedValue(
    makeOutboxDetail({
      message: makeMessage({
        id: ROOT_ID,
        senderAuthSub: "sub-sender",
        contentProtection: "plaintext",
        contentEnvelope: envelopeFor("Root subject", "Root body"),
      }),
    }),
  );
  mockGroupMessages.mockResolvedValue({
    messages: [
      {
        message: makeMessage({
          id: ROOT_ID,
          groupId: GROUP_ID,
          senderAuthSub: "sub-sender",
          contentProtection: "plaintext",
          contentEnvelope: envelopeFor("Root subject", "Root body"),
        }),
      },
    ],
  });
  mockAccess.mockResolvedValue({
    group: makeGroup(),
    mode: "member",
    membershipRole: "member",
    readScope: "member",
  });
  mockListMembers.mockResolvedValue(["sub-viewer", "sub-peer", "sub-sender"]);
  mockCoverage.mockReturnValue({
    complete: true,
    present: 3,
    required: 3,
    missingCount: 0,
    staleCount: 0,
  });
  mockOwnWrap.mockReturnValue({
    groupId: GROUP_ID,
    recipientAuthSub: "sub-viewer",
    suite: MESSAGE_E2EE_SUITE,
    recipientFingerprint: "a".repeat(64),
    ephemeralPublicKey: "b".repeat(43),
    nonce: "c".repeat(16),
    wrappedKey: "d".repeat(64),
    createdByAuthSub: "sub-viewer",
    createdAt: 1,
  });
});

describe("ThreadPage", () => {
  it("handles signed-out, missing thread, invalid service cursor, and failures", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view this thread.")).toBeInTheDocument();
    signedOut.unmount();

    mockThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const missing = render(await renderPage());
    expect(screen.getByText("This thread is not available.")).toBeInTheDocument();
    missing.unmount();

    mockMessages.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    const invalid = render(await renderPage({ cursor: "bad-cursor" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    invalid.unmount();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage());
    expect(screen.getByText(/message service is unavailable/i)).toBeInTheDocument();
    warn.mockRestore();
  });

  it("renders a standalone thread with root, flat replies, reply-to context, pagination, and reply form", async () => {
    const { container } = render(
      await renderPage({
        replyTo: "reply-0",
        cursor: "mc",
      }),
    );
    expect(mockParticipants).toHaveBeenCalledWith("session-token", "member", THREAD_ID, {
      limit: 200,
    });
    expect(mockMessages).toHaveBeenCalledWith("session-token", "member", THREAD_ID, {
      limit: 50,
      includeContent: true,
      cursor: "mc",
    });
    expect(screen.getByRole("heading", { name: "Topic Thread" })).toBeInTheDocument();
    expect(screen.getByText(/Standalone thread on a group-less root/)).toBeInTheDocument();
    expect(screen.getAllByText("Sender User").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Root subject" })).toBeInTheDocument();
    expect(screen.getAllByText("Reply zero").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Reply one").length).toBeGreaterThan(0);
    expect(screen.getByText("Replying to the root message")).toBeInTheDocument();
    expect(screen.getByText("Replying to Reply zero")).toBeInTheDocument();
    expect(container.querySelector('[data-depth="2"]')).not.toBeNull();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}?cursor=mc&cursor=mnext`,
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}`,
    );
    expect(screen.getByRole("link", { name: "← Back to inbox" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(screen.getByText(ROOT_ID.slice(0, 8))).toBeInTheDocument();

    const formProps = JSON.parse(
      screen.getByTestId("secure-message-form").getAttribute("data-props") ?? "{}",
    );
    expect(formProps).toMatchObject({
      effectiveProtection: "plaintext",
      sourceApp: "app",
      viewerAuthSub: "sub-viewer",
      rootMessageId: ROOT_ID,
      submitLabel: "Send reply",
      ownWrap: null,
      initialReplyToMessageId: "reply-0",
    });
    expect(formProps.groupId).toBeUndefined();
    expect(formProps.disabledMessage).toBeUndefined();
    expect(formProps.hiddenFields).toEqual({ threadId: THREAD_ID });
    expect(formProps.replyToOptions).toEqual(
      expect.arrayContaining([
        { value: ROOT_ID, label: "Root: Root subject" },
        expect.objectContaining({ value: "reply-0", label: expect.stringContaining("Reply zero") }),
      ]),
    );
    expect(container.innerHTML).not.toContain("sub-peer");
    expect(container.innerHTML).not.toContain("sub-sender");
    expect(container.innerHTML).not.toContain("secret-idempotency-key");
  });

  it("renders the reply form only for participants and handles failed root lookup", async () => {
    mockParticipants.mockResolvedValueOnce({
      participants: [{ authSub: "sub-other", addedAt: 1_700_000_003 }],
    });
    const denied = render(await renderPage());
    expect(formProps().disabledMessage).toBe("You cannot reply in this thread.");
    denied.unmount();

    mockParticipants.mockResolvedValueOnce({
      participants: [{ authSub: "sub-viewer", addedAt: 1_700_000_001 }],
    });
    mockOutbox.mockRejectedValueOnce(new Error("outbox down"));
    mockMessages.mockResolvedValueOnce({ messages: [] });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(await renderPage());
    expect(screen.getByText(/Root message unavailable/)).toBeInTheDocument();
    expect(screen.getByTestId("secure-message-form")).toBeInTheDocument();
    warn.mockRestore();
  });

  it("uses the inbox delivery fallback for standalone roots and rejects mismatched ids", async () => {
    mockOutbox.mockRejectedValueOnce(new Error("outbox down"));
    mockMessages.mockResolvedValueOnce({ messages: [] });
    mockInbox.mockResolvedValueOnce({
      delivery: makeDelivery(),
      message: makeMessage({
        id: ROOT_ID,
        contentProtection: "plaintext",
        contentEnvelope: envelopeFor("Inbox root", "Inbox body"),
      }),
    });
    const { container } = render(await renderPage({ rootDelivery: "delivery-1" }));
    expect(mockInbox).toHaveBeenCalledWith("session-token", "delivery-1");
    expect(screen.getByRole("heading", { name: "Inbox root" })).toBeInTheDocument();
    cleanup();

    mockOutbox.mockRejectedValueOnce(new Error("outbox down"));
    mockMessages.mockResolvedValueOnce({ messages: [] });
    mockInbox.mockResolvedValueOnce({
      delivery: makeDelivery(),
      message: makeMessage({
        id: "different-root",
        contentProtection: "plaintext",
        contentEnvelope: envelopeFor("Wrong root", "Wrong body"),
      }),
    });
    render(await renderPage({ rootDelivery: "delivery-1" }));
    expect(container.innerHTML).not.toBeUndefined();
    expect(screen.queryByRole("heading", { name: "Wrong root" })).not.toBeInTheDocument();
  });

  it("renders group threads using conversation access and posting policy", async () => {
    mockThread.mockResolvedValue({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "managed" }),
      callerIsParticipant: true,
    });
    mockAccess.mockResolvedValue({
      group: makeGroup(),
      mode: "member",
      membershipRole: "member",
      readScope: "member",
    });
    mockGroupMessages.mockResolvedValue({
      messages: [
        {
          message: makeMessage({
            id: ROOT_ID,
            groupId: GROUP_ID,
            contentProtection: "managed",
          }),
        },
      ],
    });
    mockMessages.mockResolvedValue({ messages: [] });
    render(await renderPage());
    expect(mockAccess).toHaveBeenCalledWith("session-token", expect.objectContaining({ sub: "sub-viewer" }), GROUP_ID);
    expect(mockGroupMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      includeContent: true,
    });
    expect(screen.getByText(/Group-bound thread/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← Back to conversation" })).toHaveAttribute(
      "href",
      `/messages/${GROUP_ID}`,
    );
    const parsedFormProps = formProps();
    expect(parsedFormProps).toMatchObject({
      effectiveProtection: "managed",
      groupId: GROUP_ID,
      rootMessageId: ROOT_ID,
    });
    expect(formProps().disabledMessage).toBeUndefined();
  });

  it("denies group access when conversation is hidden, deleted, or read-only", async () => {
    mockThread.mockResolvedValue({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "managed" }),
      callerIsParticipant: true,
    });
    mockAccess.mockResolvedValueOnce(null);
    const hidden = render(await renderPage());
    expect(screen.getByText("This thread is not available.")).toBeInTheDocument();
    hidden.unmount();

    mockAccess.mockResolvedValue({
      group: makeGroup({ deletedAt: 1_700_000_001 }),
      mode: "member",
      membershipRole: "member",
      readScope: "member",
    });
    mockMessages.mockResolvedValue({ messages: [] });
    const deleted = render(await renderPage());
    expect(formProps().disabledMessage).toBe("You cannot reply in this thread.");
    deleted.unmount();

    mockAccess.mockResolvedValue({
      group: makeGroup({ postPolicy: "owners" }),
      mode: "member",
      membershipRole: "member",
      readScope: "member",
    });
    render(await renderPage());
    expect(formProps().disabledMessage).toBe("You cannot reply in this thread.");
  });

  it("keeps admin non-members read-only and shows unavailable root metadata", async () => {
    mockUser.mockResolvedValue(makeAppUser({ role: "admin" }));
    mockThread.mockResolvedValue({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "managed" }),
      callerIsParticipant: false,
    });
    mockAccess.mockResolvedValue({
      group: makeGroup({ label: "team" }),
      mode: "admin_read_only",
      membershipRole: null,
      readScope: "all",
    });
    mockGroupMessages.mockResolvedValue({ messages: [] });
    mockMessages.mockResolvedValue({ messages: [] });
    render(await renderPage());
    expect(mockThread).toHaveBeenCalledWith("session-token", "all", THREAD_ID);
    expect(mockGroupMessages).toHaveBeenCalledWith("session-token", "all", GROUP_ID, {
      limit: 50,
      includeContent: true,
    });
    expect(screen.getByText(/Root message unavailable/)).toBeInTheDocument();
    expect(formProps().disabledMessage).toBe("You cannot reply in this thread.");
  });

  it("handles E2EE group threads with own wrap, coverage, opaque content, and decrypt components", async () => {
    mockThread.mockResolvedValue({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "e2ee" }),
      callerIsParticipant: true,
    });
    mockAccess.mockResolvedValue({
      group: makeGroup({ contentProtection: "e2ee" }),
      mode: "member",
      membershipRole: "member",
      readScope: "member",
    });
    mockGroupMessages.mockResolvedValue({
      messages: [
        {
          message: makeMessage({
            id: ROOT_ID,
            groupId: GROUP_ID,
            contentProtection: "e2ee",
            contentEnvelope: E2EE_ENVELOPE,
          }),
        },
      ],
    });
    mockMessages.mockResolvedValue({
      messages: [
        {
          message: makeMessage({
            id: "reply-1",
            groupId: GROUP_ID,
            contentProtection: "e2ee",
            contentEnvelope: E2EE_ENVELOPE,
            replyToMessageId: ROOT_ID,
          }),
        },
      ],
    });
    render(await renderPage());
    expect(mockCoverage).toHaveBeenCalledWith(GROUP_ID, [
      "sub-viewer",
      "sub-peer",
      "sub-sender",
    ]);
    expect(screen.getAllByTestId("e2ee-message-content")).toHaveLength(2);
    const decryptProps = JSON.parse(
      screen.getAllByTestId("e2ee-message-content")[0]!.getAttribute("data-props") ?? "{}",
    );
    expect(decryptProps).toMatchObject({
      envelope: E2EE_ENVELOPE,
      sourceApp: "app",
      groupId: GROUP_ID,
      viewerAuthSub: "sub-viewer",
    });
    expect(decryptProps.ownWrap).not.toHaveProperty("createdAt");

    const parsedFormProps = formProps();
    expect(parsedFormProps.effectiveProtection).toBe("e2ee");
    expect(parsedFormProps.ownWrap).toBeTruthy();
    expect(parsedFormProps.disabledMessage).toBeUndefined();
  });

  it("disables E2EE replies without own wrap or complete coverage and hides envelopes on metadata lists", async () => {
    mockThread.mockResolvedValue({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "e2ee" }),
      callerIsParticipant: true,
    });
    mockAccess.mockResolvedValue({
      group: makeGroup({ contentProtection: "e2ee" }),
      mode: "member",
      membershipRole: "member",
      readScope: "member",
    });
    mockOwnWrap.mockReturnValue(null);
    mockCoverage.mockReturnValue({
      complete: false,
      present: 1,
      required: 3,
      missingCount: 2,
      staleCount: 0,
    });
    mockGroupMessages.mockResolvedValue({
      messages: [
        {
          message: (() => {
            const message = makeMessage({
              id: ROOT_ID,
              groupId: GROUP_ID,
              contentProtection: "e2ee",
            });
            delete message.contentEnvelope;
            return message;
          })(),
        },
      ],
    });
    mockMessages.mockResolvedValue({
      messages: [
        {
          message: (() => {
            const message = makeMessage({
              id: "reply-1",
              groupId: GROUP_ID,
              contentProtection: "e2ee",
            });
            delete message.contentEnvelope;
            return message;
          })(),
        },
      ],
    });
    const { container } = render(await renderPage());
    expect(screen.queryByTestId("e2ee-message-content")).not.toBeInTheDocument();
    expect(formProps().disabledMessage).toBe("You cannot reply in this thread.");
    expect(container.innerHTML).not.toContain(E2EE_ENVELOPE);
  });

  it("falls back from all scope to member for group threads and reports read failures", async () => {
    mockUser.mockResolvedValue(makeAppUser({ role: "admin" }));
    mockThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 403, code: "capability_scope" }),
    );
    mockThread.mockResolvedValueOnce({
      thread: makeThread({ groupId: GROUP_ID, contentProtection: "managed" }),
      callerIsParticipant: true,
    });
    mockAccess.mockResolvedValue({
      group: makeGroup(),
      mode: "admin_read_only",
      membershipRole: null,
      readScope: "all",
    });
    mockGroupMessages.mockResolvedValue({ messages: [] });
    mockMessages.mockResolvedValue({ messages: [] });
    render(await renderPage());
    expect(mockThread).toHaveBeenNthCalledWith(1, "session-token", "all", THREAD_ID);
    expect(mockThread).toHaveBeenNthCalledWith(2, "session-token", "member", THREAD_ID);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockUser.mockResolvedValue(makeAppUser());
    mockThread.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    cleanup();
    render(await renderPage());
    expect(screen.getByText(/unavailable/i)).toBeInTheDocument();
    warn.mockRestore();
  });
});
