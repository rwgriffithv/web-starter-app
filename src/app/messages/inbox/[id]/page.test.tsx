import { render, screen } from "@testing-library/react";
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
    isMessageConfigured: vi.fn(),
    getInboxItem: vi.fn(),
    getGroup: vi.fn(),
    getThread: vi.fn(),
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
  return { ...actual, listAllGroupMembers: vi.fn() };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./inbox-actions", () => ({
  InboxActions: (props: { id: string; state: string }) => (
    <div data-testid="inbox-actions" data-props={JSON.stringify(props)} />
  ),
}));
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
  getGroup,
  getInboxItem,
  getThread,
  isMessageConfigured,
  type Message,
  type MessageGroup,
} from "@/lib/message-client";
import {
  getCryptoGroupWrapCoverage,
  getOwnCryptoGroupWrap,
} from "@/lib/message-crypto-store";
import { listAllGroupMembers } from "@/lib/message-server";
import {
  MESSAGE_E2EE_SUITE,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  encodeContentEnvelope,
} from "@/lib/message-crypto-protocol";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import {
  VIEWER,
  makeAppUser,
  makeDelivery,
  makeInboxDetail,
  makeMessage,
  makeServiceMessage,
} from "@/test/message-fixtures";
import { resolveUserLabels } from "../../labels";
import InboxDetailPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetInboxItem = vi.mocked(getInboxItem);
const mockLabels = vi.mocked(resolveUserLabels);
const mockGetGroup = vi.mocked(getGroup);
const mockGetThread = vi.mocked(getThread);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockOwnWrap = vi.mocked(getOwnCryptoGroupWrap);
const mockListMembers = vi.mocked(listAllGroupMembers);

const DELIVERY_ID = "22222222-2222-4222-8222-222222222222";
const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const ROOT_ID = "root-message-0001";
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array([1, 2, 3]),
  }),
);

function envelopeMessage(overrides: Partial<Message> = {}): Message {
  return makeMessage({
    senderAuthSub: "sub-sender",
    contentEnvelope: buildPlaintextEnvelope({
      kind: "demo_note",
      subject: "Hello there",
      body: "Line one\nLine two",
      actionUrl: "https://example.test/open",
      data: { ticket: 42 },
    }),
    ...overrides,
  });
}

function makeGroup(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: "g1",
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
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function renderPage(
  id = DELIVERY_ID,
  query: Record<string, string | string[] | undefined> = {},
) {
  return InboxDetailPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(query),
  });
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
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: false }],
    }),
  );
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockGetInboxItem.mockResolvedValue(
    makeInboxDetail({ message: envelopeMessage() }),
  );
  mockGetGroup.mockResolvedValue({ group: makeGroup() });
  mockGetThread.mockResolvedValue({
    thread: {
      id: "t1",
      groupId: "g1",
      label: "topic",
      rootMessageId: ROOT_ID,
      contentProtection: "managed",
      createdAt: 1,
      updatedAt: 1,
    },
    callerIsParticipant: true,
  });
  mockCoverage.mockReturnValue({
    complete: true,
    present: 1,
    required: 1,
    missingCount: 0,
    staleCount: 0,
  });
  mockListMembers.mockResolvedValue(["sub-viewer", "sub-sender"]);
  mockOwnWrap.mockReturnValue({
    groupId: "g1",
    recipientAuthSub: VIEWER.sub,
    suite: MESSAGE_E2EE_SUITE,
    recipientFingerprint: "a".repeat(64),
    ephemeralPublicKey: "b".repeat(43),
    nonce: "c".repeat(16),
    wrappedKey: "d".repeat(64),
    createdByAuthSub: VIEWER.sub,
    createdAt: 1,
  });
  mockLabels.mockResolvedValue(
    new Map([
      [
        "sub-sender",
        { label: "Admin User", admin: true, canReply: true, username: "admin.user" },
      ],
    ]),
  );
});

describe("InboxDetailPage", () => {
  it("handles signed-out, unconfigured, missing token, not-found, and unavailable states", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(mockGetInboxItem).not.toHaveBeenCalled();
    signedOut.unmount();

    mockConfigured.mockReturnValueOnce(false);
    const off = render(await renderPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    off.unmount();

    mockToken.mockResolvedValueOnce(null);
    const noToken = render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    noToken.unmount();

    mockGetInboxItem.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const missing = render(await renderPage());
    expect(screen.getByRole("heading", { name: "Message not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute("href", "/messages/inbox");
    missing.unmount();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetInboxItem.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage("some-id"));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/inbox/some-id",
    );
    warn.mockRestore();
  });

  it("renders sender/admin badge, recipient, decoded content, action link, data, and inbox actions", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        delivery: makeDelivery({ id: DELIVERY_ID, state: "read" }),
        message: envelopeMessage(),
      }),
    );
    const { container } = render(await renderPage());
    expect(mockGetInboxItem).toHaveBeenCalledWith("session-token", DELIVERY_ID);
    expect(mockLabels).toHaveBeenCalledWith(["sub-sender"], {
      sub: VIEWER.sub,
      username: VIEWER.username,
    });
    expect(screen.getByRole("heading", { name: "Hello there" })).toBeInTheDocument();
    expect(screen.getByText("Admin User")).toBeInTheDocument();
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.getByText("You")).toBeInTheDocument();
    expect(screen.getByText("Read")).toBeInTheDocument();
    expect(screen.getByText("Line one Line two")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open link" })).toHaveAttribute(
      "href",
      "https://example.test/open",
    );
    expect(screen.getByRole("link", { name: "Open link" })).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/"ticket": 42/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "← Messages" })).toHaveAttribute(
      "href",
      "/messages",
    );
    expect(screen.getByRole("link", { name: "← Back to inbox" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(
      JSON.parse(screen.getByTestId("inbox-actions").getAttribute("data-props") ?? "{}"),
    ).toEqual({ id: DELIVERY_ID, state: "read" });
    expect(container.innerHTML).not.toContain("sub-sender");
  });

  it("handles service senders and uses archived navigation", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        delivery: makeDelivery({ state: "archived" }),
        message: makeServiceMessage({
          contentEnvelope: buildPlaintextEnvelope({
            kind: "demo_note",
            subject: "System note",
            body: "Body",
          }),
        }),
      }),
    );
    render(await renderPage());
    expect(screen.getByText("System (app)")).toBeInTheDocument();
    expect(screen.getAllByText("Archived").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "← Back to archived" })).toHaveAttribute(
      "href",
      "/messages/inbox?state=archived",
    );
    expect(
      JSON.parse(screen.getByTestId("inbox-actions").getAttribute("data-props") ?? "{}"),
    ).toEqual({ id: DELIVERY_ID, state: "archived" });
  });

  it("shows the start-thread reply form for standalone plaintext or managed roots", async () => {
    render(await renderPage());
    const replySection = screen
      .getByRole("heading", { name: "Reply in thread" })
      .closest("section")!;
    const props = JSON.parse(
      replySection.querySelector('[data-testid="secure-message-form"]')?.getAttribute("data-props") ??
        "{}",
    );
    expect(props).toMatchObject({
      effectiveProtection: "plaintext",
      sourceApp: "app",
      viewerAuthSub: VIEWER.sub,
      rootMessageId: MESSAGE_ID,
      submitLabel: "Post first thread reply",
      showThreadLabel: true,
      hiddenFields: {
        rootMessageId: MESSAGE_ID,
        surface: "inbox",
        reference: DELIVERY_ID,
      },
      threadLabels: [{ label: "topic", displayName: "Topic Thread" }],
      ownWrap: null,
    });
    expect(props.groupId).toBeUndefined();
  });

  it("renders group/thread metadata and suppresses replies for existing threads", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: envelopeMessage({
          groupId: "g1",
          threadId: "t1",
          replyToMessageId: "m0",
        }),
      }),
    );
    const { container } = render(await renderPage(DELIVERY_ID, { threadExists: "1" }));
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "member", "g1");
    expect(mockGetThread).toHaveBeenCalledWith("session-token", "member", "t1");
    expect(screen.getByText("This message already has a thread.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Team Room" })).toHaveAttribute(
      "href",
      "/messages/g1",
    );
    expect(screen.getByRole("link", { name: "Topic Thread" })).toHaveAttribute(
      "href",
      "/messages/threads/t1",
    );
    expect(screen.getByText("An earlier message")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Reply in thread" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("sub-sender");
  });

  it("handles metadata lookup failures and admin read scope", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockUser.mockResolvedValueOnce(makeAppUser({ role: "admin" }));
    mockGetInboxItem.mockResolvedValueOnce(
      makeInboxDetail({
        message: envelopeMessage({ groupId: "g1", threadId: "t1", replyToMessageId: "m0" }),
      }),
    );
    mockGetGroup.mockRejectedValueOnce(new Error("group down"));
    mockGetThread.mockRejectedValueOnce(new Error("thread down"));
    const { container } = render(await renderPage());
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "all", "g1");
    expect(mockGetThread).toHaveBeenCalledWith("session-token", "all", "t1");
    expect(screen.getByText("Group message")).toBeInTheDocument();
    expect(screen.getAllByText("Thread").length).toBeGreaterThan(0);
    expect(screen.getByText("An earlier message")).toBeInTheDocument();
    warn.mockRestore();
    container.remove();
  });

  it("decides start-thread eligibility from group post policy, deletion, and one-member direct groups", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({ message: envelopeMessage({ groupId: "g1" }) }),
    );
    mockGetGroup.mockResolvedValueOnce({ group: makeGroup({ postPolicy: "owners" }) });
    const denied = render(await renderPage());
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
    denied.unmount();

    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({ message: envelopeMessage({ groupId: "g1" }) }),
    );
    mockGetGroup.mockResolvedValueOnce({ group: makeGroup({ deletedAt: 5 }) });
    const deleted = render(await renderPage());
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
    deleted.unmount();

    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({ message: envelopeMessage({ groupId: "g1" }) }),
    );
    mockGetGroup.mockResolvedValueOnce({
      group: makeGroup({ kind: "direct", memberCount: 1 }),
    });
    const direct = render(await renderPage());
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
    direct.unmount();

    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({ message: envelopeMessage({ groupId: "g1" }) }),
    );
    mockGetGroup.mockResolvedValueOnce({
      group: makeGroup({ kind: "direct", memberCount: 2 }),
    });
    render(await renderPage());
    expect(screen.getByRole("heading", { name: "Reply in thread" })).toBeInTheDocument();
    expect(
      JSON.parse(screen.getByTestId("secure-message-form").getAttribute("data-props") ?? "{}"),
    ).toMatchObject({ groupId: "g1", effectiveProtection: "managed" });
  });

  it("renders E2EE content and requires complete wraps/own wrap for replies", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: makeMessage({
          senderAuthSub: "sub-sender",
          groupId: "g1",
          contentProtection: "e2ee",
          contentEnvelope: E2EE_ENVELOPE,
        }),
      }),
    );
    mockGetGroup.mockResolvedValue({ group: makeGroup({ contentProtection: "e2ee" }) });
    const { unmount } = render(await renderPage());
    expect(mockCoverage).toHaveBeenCalledWith("g1", ["sub-viewer", "sub-sender"]);
    expect(mockOwnWrap).toHaveBeenCalledWith({
      authSub: VIEWER.sub,
      groupId: "g1",
      activeMember: true,
    });
    const decryptProps = JSON.parse(
      screen.getByTestId("e2ee-message-content").getAttribute("data-props") ?? "{}",
    );
    expect(decryptProps).toMatchObject({
      envelope: E2EE_ENVELOPE,
      sourceApp: "app",
      groupId: "g1",
      viewerAuthSub: VIEWER.sub,
    });
    expect(decryptProps.ownWrap).not.toHaveProperty("createdAt");
    expect(
      JSON.parse(screen.getByTestId("secure-message-form").getAttribute("data-props") ?? "{}"),
    ).toMatchObject({ effectiveProtection: "e2ee", groupId: "g1" });
    unmount();

    mockCoverage.mockReturnValueOnce({
      complete: false,
      present: 0,
      required: 2,
      missingCount: 2,
      staleCount: 0,
    });
    const incomplete = render(await renderPage());
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
    incomplete.unmount();

    mockOwnWrap.mockReturnValueOnce(null);
    render(await renderPage());
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
  });

  it("shows an unsupported notice for standalone E2EE inbox messages", async () => {
    mockGetInboxItem.mockResolvedValue(
      makeInboxDetail({
        message: makeMessage({
          senderAuthSub: "sub-sender",
          contentProtection: "e2ee",
          contentEnvelope: E2EE_ENVELOPE,
        }),
      }),
    );
    render(await renderPage());
    expect(
      screen.getByText(
        "Encrypted message — standalone end-to-end encrypted messages are not supported.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("e2ee-message-content")).not.toBeInTheDocument();
    expect(screen.queryByTestId("secure-message-form")).not.toBeInTheDocument();
  });

  it("renders metadata-only messages without content or decipher components", async () => {
    const metadataMessage = makeMessage({
      senderAuthSub: "sub-sender",
      contentProtection: "managed",
    });
    delete metadataMessage.contentEnvelope;
    mockGetInboxItem.mockResolvedValue({
      delivery: makeDelivery({ id: DELIVERY_ID }),
      message: metadataMessage,
    });
    render(await renderPage());
    expect(screen.getByRole("heading", { name: "Message — open to view" })).toBeInTheDocument();
    expect(screen.getAllByText("Managed encryption").length).toBeGreaterThan(0);
    expect(screen.queryByText("Line one Line two")).not.toBeInTheDocument();
  });
});
