import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    listGroupMessages: vi.fn(),
    listGroupMembers: vi.fn(),
    logMessageFailure: vi.fn(),
  };
});
vi.mock("@/lib/message-labels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-labels")>();
  return {
    ...actual,
    getMessageGroupNonAdminCap: vi.fn(),
    getMessageLabelCatalog: vi.fn(),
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
    messageSourceApp: vi.fn(() => "app"),
  };
});
vi.mock("../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("../crypto/secure-message-form", () => ({
  SecureMessageForm: (props: Record<string, unknown>) => (
    <div
      data-testid="secure-message-form"
      data-props={JSON.stringify({ ...props, action: undefined })}
    />
  ),
}));
vi.mock("../crypto/e2ee-message-content", () => ({
  E2eeMessageContent: (props: Record<string, unknown>) => (
    <div data-testid="e2ee-message-content" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../crypto/e2ee-group-setup", () => ({
  E2eeGroupSetup: (props: Record<string, unknown>) => (
    <div data-testid="e2ee-group-setup" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("../actions", () => ({
  addConversationMembersAction: vi.fn(),
  deleteConversationAction: vi.fn(),
  removeConversationMembersAction: vi.fn(),
  sendConversationMessageAction: vi.fn(),
  setConversationMemberRoleAction: vi.fn(),
  updateConversationSettingsAction: vi.fn(),
}));
vi.mock("../threads/actions", () => ({ createThreadAction: vi.fn() }));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  listGroupMembers,
  listGroupMessages,
  logMessageFailure,
  type Message,
  type MessageGroup,
  type MessageListItem,
} from "@/lib/message-client";
import {
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  type MessageLabelCatalog,
} from "@/lib/message-labels";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import {
  getConversationForViewer,
  listAllGroupMembers,
  type ConversationAccess,
} from "@/lib/message-server";
import {
  MESSAGE_E2EE_SUITE,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  encodeContentEnvelope,
} from "@/lib/message-crypto-protocol";
import { encryptManagedEnvelope } from "@/lib/message-content-crypto";
import { decodeMessageForServerView } from "@/lib/message-server";
import { makeAppUser, makeMessage } from "@/test/message-fixtures";
import { resolveUserLabels } from "../labels";
import ConversationDetailPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockMessages = vi.mocked(listGroupMessages);
const mockGroupMembers = vi.mocked(listGroupMembers);
const mockLogFailure = vi.mocked(logMessageFailure);
const mockCatalog = vi.mocked(getMessageLabelCatalog);
const mockCap = vi.mocked(getMessageGroupNonAdminCap);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockOwnWrap = vi.mocked(getOwnCryptoGroupWrap);
const mockAccess = vi.mocked(getConversationForViewer);
const mockListMembers = vi.mocked(listAllGroupMembers);
const mockLabels = vi.mocked(resolveUserLabels);

const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const ROOT_ID = "root-message-1";
const THREAD_ID = "thread-1";
const SENDER_SUB = "sub-sender";
const FINGERPRINT = "a".repeat(64);
const KEY_HEX = "0123456789abcdef".repeat(4);
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12).fill(2),
    ciphertext: new Uint8Array([1, 2, 3, 4]),
  }),
);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "team",
      displayName: "Team Room",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
  ],
  threads: [{ label: "topic", displayName: "Topic Thread" }],
};

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room",
    displayName: "Team Room",
    contentProtection: "plaintext",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    memberCount: 2,
    membershipVersion: 1,
    role: "owner",
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function access(overrides: Partial<MessageGroup> = {}, partial: Partial<ConversationAccess> = {}): ConversationAccess {
  const g = group(overrides);
  return {
    group: g,
    mode: partial.mode ?? (g.role === "owner" ? "owner" : g.role === "member" ? "member" : "none"),
    membershipRole: partial.membershipRole ?? g.role,
    readScope: partial.readScope ?? "member",
    ...partial,
  };
}

function plaintextItem(id = "message-1", overrides: Partial<Message> = {}): MessageListItem {
  return {
    message: makeMessage({
      id,
      groupId: GROUP_ID,
      senderAuthSub: SENDER_SUB,
      contentProtection: "plaintext",
      contentEnvelope: buildPlaintextEnvelope({
        kind: "demo_note",
        subject: "Launch update",
        body: "Line one\nLine two",
        actionUrl: "https://example.test/launch",
        data: { ticket: 42 },
      }),
      ...overrides,
    }),
    delivery: {
      id: `delivery-${id}`,
      state: "unread",
      createdAt: 1_700_000_000,
      updatedAt: 1_700_000_000,
    },
  };
}

function e2eeItem(id = "e2ee-1", overrides: Partial<Message> = {}): MessageListItem {
  return {
    message: makeMessage({
      id,
      groupId: GROUP_ID,
      senderAuthSub: SENDER_SUB,
      contentProtection: "e2ee",
      contentEnvelope: E2EE_ENVELOPE,
      ...overrides,
    }),
  };
}

function renderPage(
  id = GROUP_ID,
  query: Record<string, string | string[] | undefined> = {},
) {
  return ConversationDetailPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(query),
  });
}

function formProps(container: HTMLElement): Array<Record<string, unknown>> {
  return [...container.querySelectorAll('[data-testid="secure-message-form"]')].map(
    (node) => JSON.parse(node.getAttribute("data-props") ?? "{}") as Record<string, unknown>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MESSAGE_CONTENT_KEY = KEY_HEX;
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockCatalog.mockReturnValue(catalog);
  mockCap.mockReturnValue(20);
  mockAccess.mockResolvedValue(access());
  mockMessages.mockResolvedValue({ messages: [plaintextItem()] });
  mockGroupMembers.mockResolvedValue({
    members: [{ authSub: SENDER_SUB, role: "member", addedAt: 1_700_000_000 }],
  });
  mockListMembers.mockResolvedValue(["sub-viewer", SENDER_SUB]);
  mockCoverage.mockReturnValue({
    complete: true,
    present: 2,
    required: 2,
    missingCount: 0,
    staleCount: 0,
  });
  mockOwnWrap.mockReturnValue({
    groupId: GROUP_ID,
    recipientAuthSub: "sub-viewer",
    suite: MESSAGE_E2EE_SUITE,
    recipientFingerprint: FINGERPRINT,
    ephemeralPublicKey: "eph",
    nonce: "nonce",
    wrappedKey: "wrapped",
    createdByAuthSub: "sub-viewer",
    createdAt: 1000,
  });
  mockLabels.mockResolvedValue(
    new Map([
      [SENDER_SUB, { label: "Sender User", admin: false, canReply: false, username: "sender" }],
    ]),
  );
});

describe("ConversationDetailPage states and access", () => {
  it("handles signed-out, missing token, missing access, and access failures", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view this conversation.")).toBeInTheDocument();
    expect(mockMessages).not.toHaveBeenCalled();
    signedOut.unmount();

    mockToken.mockResolvedValueOnce(null);
    const noToken = render(await renderPage());
    expect(screen.getByText("Sign in to view this conversation.")).toBeInTheDocument();
    noToken.unmount();

    mockAccess.mockResolvedValueOnce(null);
    const missing = render(await renderPage());
    expect(screen.getByRole("heading", { name: "Conversation not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to conversations" })).toHaveAttribute(
      "href",
      "/messages",
    );
    missing.unmount();

    mockAccess.mockRejectedValueOnce(new Error("boom"));
    render(await renderPage());
    expect(screen.getByText("This conversation is unavailable right now.")).toBeInTheDocument();
    expect(mockLogFailure).toHaveBeenCalledWith("conversation access", expect.any(Error));
  });

  it("rejects malformed query cursors before loading messages and recovers from service invalid_cursor", async () => {
    const invalid = render(await renderPage(GROUP_ID, { cursor: "x".repeat(257) }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/${GROUP_ID}`,
    );
    expect(mockMessages).not.toHaveBeenCalled();
    invalid.unmount();

    mockMessages.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(await renderPage(GROUP_ID, { cursor: "stale" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(mockMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      includeContent: true,
      cursor: "stale",
    });
  });

  it("maps message service failures through the shared error mapper", async () => {
    mockMessages.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage());
    expect(
      screen.getByText("The message service is unavailable. Try again shortly."),
    ).toBeInTheDocument();
    expect(mockLogFailure).toHaveBeenCalledWith("conversation messages", expect.any(MessageServiceError));
  });
});

describe("ConversationDetailPage plaintext/owner view", () => {
  it("renders decoded message content, member directory, settings, send form, and reply-in-thread form", async () => {
    const { container } = render(await renderPage());
    expect(mockMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      includeContent: true,
    });
    expect(mockGroupMembers).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 200,
    });
    expect(screen.getByRole("heading", { name: "Team Room" })).toBeInTheDocument();
    expect(screen.getAllByText("Plaintext").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Room").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sender User").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Launch update" })).toBeInTheDocument();
    expect(screen.getByText("Line one Line two")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open link" })).toHaveAttribute(
      "href",
      "https://example.test/launch",
    );
    expect(screen.getByText(/"ticket": 42/)).toBeInTheDocument();
    expect(screen.getByText("@sender")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conversation settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save name" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save policy" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add members" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove members" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Update role" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete conversation" })).toBeInTheDocument();
    expect(screen.queryByText(/Adding or removing members is disabled/)).not.toBeInTheDocument();

    const forms = formProps(container);
    expect(forms).toHaveLength(2);
    expect(forms[0]).toMatchObject({
      hiddenFields: {
        rootMessageId: "message-1",
        surface: "conversation",
        reference: GROUP_ID,
      },
      effectiveProtection: "plaintext",
      sourceApp: "app",
      viewerAuthSub: "sub-viewer",
      groupId: GROUP_ID,
      rootMessageId: "message-1",
      submitLabel: "Post first thread reply",
      showThreadLabel: true,
      threadLabels: [{ label: "topic", displayName: "Topic Thread" }],
    });
    expect(forms[0]?.disabledMessage).toBeUndefined();
    expect(forms[1]).toMatchObject({
      hiddenFields: { groupId: GROUP_ID },
      effectiveProtection: "plaintext",
      sourceApp: "app",
      viewerAuthSub: "sub-viewer",
      groupId: GROUP_ID,
      submitLabel: "Send message",
    });
    expect(forms[1]?.disabledMessage).toBeUndefined();
    expect(screen.queryByRole("link", { name: /View thread/ })).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain(SENDER_SUB);
    expect(container.innerHTML).not.toContain("auth_sub");
  });

  it("decodes managed messages with thread root AAD and displays thread links plus paginated cursor history", async () => {
    const managedEnvelope = await encryptManagedEnvelope(
      { kind: "demo_note", subject: "Managed subject", body: "Managed body" },
      { sourceApp: "app", groupId: GROUP_ID, rootMessageId: ROOT_ID },
    );
    const managedMessage = makeMessage({
      id: "managed-1",
      groupId: GROUP_ID,
      threadId: THREAD_ID,
      senderAuthSub: SENDER_SUB,
      contentProtection: "managed",
      contentEnvelope: managedEnvelope,
    });
    mockMessages.mockResolvedValueOnce({
      messages: [
        {
          message: makeMessage({ id: "root-1", groupId: GROUP_ID }),
          thread: {
            id: THREAD_ID,
            rootMessageId: ROOT_ID,
            label: "topic",
            replyCount: 2,
          },
        },
        {
          message: managedMessage,
          thread: {
            id: THREAD_ID,
            rootMessageId: ROOT_ID,
            label: "topic",
            replyCount: 2,
          },
        },
      ],
      nextCursor: "next",
    });
    mockAccess.mockResolvedValueOnce(
      access({ postPolicy: "owners" }, { mode: "owner", membershipRole: "owner" }),
    );
    const { container } = render(
      await renderPage(GROUP_ID, { cursor: ["old", "top"] }),
    );
    expect(mockMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      includeContent: true,
      cursor: "top",
    });
    expect(screen.getByRole("heading", { name: "Hello there" })).toBeInTheDocument();
    // Flat replies are only reachable through their thread page.
    expect(screen.queryByRole("heading", { name: "Managed subject" })).not.toBeInTheDocument();
    expect(screen.queryByText("Managed body")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View thread (2 replies)" })).toHaveAttribute(
      "href",
      `/messages/threads/${THREAD_ID}`,
    );
    expect(formProps(container)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      `/messages/${GROUP_ID}?cursor=old`,
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      `/messages/${GROUP_ID}?cursor=old&cursor=top&cursor=next`,
    );
    const rootlessMessage = { ...managedMessage };
    delete rootlessMessage.threadId;
    await expect(
      decodeMessageForServerView(rootlessMessage, { rootMessageId: "different-root" }),
    ).rejects.toThrow();
  });

  it("disables replies when a member cannot post and hides the member directory when configured", async () => {
    mockAccess.mockResolvedValueOnce(
      access(
        {
          postPolicy: "owners",
          memberVisibility: "owners",
          role: "member",
        },
        { mode: "member", membershipRole: "member" },
      ),
    );
    const { container } = render(await renderPage());
    expect(mockGroupMembers).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Conversation settings" })).not.toBeInTheDocument();
    expect(screen.getByText("This conversation's member directory is hidden.")).toBeInTheDocument();
    const forms = formProps(container);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({
      submitLabel: "Send message",
      disabledMessage: "Only conversation owners can post in this conversation.",
    });
    expect(screen.queryByText("Reply in thread")).not.toBeInTheDocument();
  });

  it("disables send for one-member direct conversations and deleted conversations", async () => {
    mockAccess.mockResolvedValueOnce(
      access({ kind: "direct", label: "direct", displayName: "Direct conversation", memberCount: 1 }),
    );
    const direct = render(await renderPage());
    expect(formProps(direct.container)[0]).toMatchObject({
      submitLabel: "Send message",
      disabledMessage: "This direct conversation has no recipients.",
    });
    direct.unmount();

    mockAccess.mockResolvedValueOnce(
      access({ deletedAt: 1_700_000_500 }),
    );
    const { container } = render(await renderPage());
    expect(
      screen.getByText("This conversation has been deleted; writes are disabled."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Conversation settings" })).not.toBeInTheDocument();
    expect(formProps(container)[0]).toMatchObject({
      disabledMessage: "This conversation has been deleted and is read-only.",
    });
    expect(screen.getByText("Launch update")).toBeInTheDocument();
  });
});

describe("ConversationDetailPage E2EE and admin views", () => {
  it("renders E2EE setup, decrypt props, fixed membership notice, and blocks sending until wraps are complete", async () => {
    mockAccess.mockResolvedValueOnce(
      access({ contentProtection: "e2ee" }, { mode: "owner", membershipRole: "owner" }),
    );
    mockCoverage.mockReturnValue({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    mockMessages.mockResolvedValueOnce({
      messages: [e2eeItem("e2ee-1")],
    });
    mockListMembers.mockResolvedValueOnce(["sub-viewer", SENDER_SUB]);
    mockLabels.mockResolvedValueOnce(
      new Map([[SENDER_SUB, { label: "Sender User", admin: false, canReply: false }]]),
    );
    const { container } = render(await renderPage(GROUP_ID, { setup: "1" }));
    expect(mockListMembers).toHaveBeenCalledWith("session-token", "member", GROUP_ID);
    expect(mockCoverage).toHaveBeenCalledWith(GROUP_ID, ["sub-viewer", SENDER_SUB]);
    expect(mockOwnWrap).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      groupId: GROUP_ID,
      activeMember: true,
    });
    expect(
      JSON.parse(
        container.querySelector('[data-testid="e2ee-group-setup"]')?.getAttribute("data-props") ??
          "null",
      ),
    ).toEqual({
      groupId: GROUP_ID,
      viewerAuthSub: "sub-viewer",
      isOwner: true,
      coverageComplete: false,
      ownWrap: {
        groupId: GROUP_ID,
        recipientAuthSub: "sub-viewer",
        suite: MESSAGE_E2EE_SUITE,
        recipientFingerprint: FINGERPRINT,
        ephemeralPublicKey: "eph",
        nonce: "nonce",
        wrappedKey: "wrapped",
        createdByAuthSub: "sub-viewer",
      },
      autoStart: true,
    });
    expect(container.querySelector('[data-testid="e2ee-message-content"]')).not.toBeNull();
    expect(screen.getByText(/End-to-end encrypted conversation: membership is fixed/)).toBeInTheDocument();
    expect(screen.getByText(/Encrypted conversation membership is fixed/)).toBeInTheDocument();
    expect(screen.getByText(/Adding or removing members is disabled for end-to-end encrypted conversations/)).toBeInTheDocument();
    const forms = formProps(container);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({
      submitLabel: "Send message",
      disabledMessage: "Finish encryption setup before sending messages.",
    });
    expect(screen.queryByText("Reply in thread")).not.toBeInTheDocument();
  });

  it("passes own wrap to member E2EE root decryption and hides thread replies", async () => {
    mockAccess.mockResolvedValueOnce(
      access({ contentProtection: "e2ee" }, { mode: "member", membershipRole: "member" }),
    );
    const envelope = await encryptManagedEnvelope(
      { kind: "demo_note", subject: "Managed", body: "Body" },
      { sourceApp: "app", groupId: GROUP_ID },
    );
    mockMessages.mockResolvedValueOnce({
      messages: [
        {
          ...e2eeItem("e2ee-root", { contentEnvelope: E2EE_ENVELOPE }),
          thread: { id: THREAD_ID, rootMessageId: ROOT_ID, label: "topic", replyCount: 1 },
        },
        {
          ...e2eeItem("e2ee-thread", { threadId: THREAD_ID, contentEnvelope: E2EE_ENVELOPE }),
          thread: { id: THREAD_ID, rootMessageId: ROOT_ID, label: "topic" },
        },
      ],
    });
    mockListMembers.mockResolvedValueOnce(["sub-viewer", SENDER_SUB]);
    const { container } = render(await renderPage());
    expect(
      JSON.parse(
        container
          .querySelector('[data-testid="e2ee-message-content"]')
          ?.getAttribute("data-props") ?? "null",
      ),
    ).toEqual({
      envelope: E2EE_ENVELOPE,
      sourceApp: "app",
      groupId: GROUP_ID,
      viewerAuthSub: "sub-viewer",
      ownWrap: {
        groupId: GROUP_ID,
        recipientAuthSub: "sub-viewer",
        suite: MESSAGE_E2EE_SUITE,
        recipientFingerprint: FINGERPRINT,
        ephemeralPublicKey: "eph",
        nonce: "nonce",
        wrappedKey: "wrapped",
        createdByAuthSub: "sub-viewer",
      },
    });
    expect(envelope).toBeTruthy();
    expect(container.querySelector('[data-testid="e2ee-group-setup"]')).not.toBeNull();
    const forms = formProps(container);
    expect(forms).toHaveLength(1);
    expect(forms[0]).toMatchObject({
      effectiveProtection: "e2ee",
      groupId: GROUP_ID,
      submitLabel: "Send message",
    });
    expect(forms[0]?.disabledMessage).toBeUndefined();
  });

  it("shows admin read-only notice, decodes server-readable content, and keeps E2EE ciphertext opaque", async () => {
    mockAccess.mockResolvedValueOnce(
      access(
        { contentProtection: "managed", role: null },
        { mode: "admin_read_only", membershipRole: null, readScope: "all" },
      ),
    );
    const managedEnvelope = await encryptManagedEnvelope(
      { kind: "demo_note", subject: "Admin visible managed", body: "Managed body" },
      { sourceApp: "app", groupId: GROUP_ID },
    );
    mockMessages.mockResolvedValueOnce({
      messages: [
        plaintextItem("plain-1"),
        {
          message: makeMessage({
            id: "managed-1",
            groupId: GROUP_ID,
            senderAuthSub: SENDER_SUB,
            contentProtection: "managed",
            contentEnvelope: managedEnvelope,
          }),
        },
        e2eeItem("e2ee-1"),
      ],
    });
    mockGroupMembers.mockResolvedValueOnce({
      members: [{ authSub: SENDER_SUB, role: "member", addedAt: 1_700_000_000 }],
    });
    const { container } = render(await renderPage());
    expect(mockAccess).toHaveBeenCalledWith("session-token", expect.objectContaining({ sub: "sub-viewer" }), GROUP_ID);
    expect(mockMessages).toHaveBeenCalledWith("session-token", "all", GROUP_ID, {
      limit: 50,
      includeContent: true,
    });
    expect(screen.getByText(/Admin read-only view: you can read this conversation/)).toBeInTheDocument();
    expect(screen.getByText("Launch update")).toBeInTheDocument();
    expect(screen.getByText("Admin visible managed")).toBeInTheDocument();
    expect(screen.getByText("Managed body")).toBeInTheDocument();
    expect(
      screen.getByText("End-to-end encrypted message — ciphertext only for non-member admins."),
    ).toBeInTheDocument();
    expect(container.querySelector('[data-testid="e2ee-message-content"]')).toBeNull();
    expect(container.querySelector('[data-testid="e2ee-group-setup"]')).toBeNull();
    expect(container.querySelector('[data-testid="secure-message-form"]')).not.toBeNull();
    expect(formProps(container)[0]).toMatchObject({
      disabledMessage: "Admin read-only view: you are not a member of this conversation.",
      effectiveProtection: "managed",
    });
    expect(screen.queryByRole("heading", { name: "Conversation settings" })).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain(E2EE_ENVELOPE);
  });

  it("disables sending/E2EE setup when the viewer wrap is missing and handles decomposition failures", async () => {
    mockAccess.mockResolvedValueOnce(
      access({ contentProtection: "e2ee" }, { mode: "member", membershipRole: "member" }),
    );
    mockOwnWrap.mockReturnValueOnce(null);
    mockMessages.mockResolvedValueOnce({ messages: [e2eeItem()] });
    mockListMembers.mockResolvedValueOnce(["sub-viewer", SENDER_SUB]);
    const { container } = render(await renderPage());
    expect(formProps(container)[0]).toMatchObject({
      disabledMessage:
        "Your conversation key is missing on this account; repair or restore encryption first.",
    });
    expect(container.querySelector('[data-testid="e2ee-message-content"]')).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Conversation settings" })).not.toBeInTheDocument();
  });
});
