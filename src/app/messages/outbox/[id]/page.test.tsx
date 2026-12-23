import { render, screen, within } from "@testing-library/react";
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
    getOutboxItem: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, getOwnCryptoGroupWrap: vi.fn() };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./retry-button", () => ({
  FanoutRetryButton: (props: Record<string, unknown>) => (
    <div data-testid="retry-button" data-props={JSON.stringify(props)} />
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
  getOutboxItem,
  isMessageConfigured,
  type Message,
  type OutboxDetail,
} from "@/lib/message-client";
import { getOwnCryptoGroupWrap } from "@/lib/message-crypto-store";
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
  makeMessage,
  makeOutboxDetail,
} from "@/test/message-fixtures";
import { resolveUserLabels } from "../../labels";
import OutboxDetailPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetOutboxItem = vi.mocked(getOutboxItem);
const mockLabels = vi.mocked(resolveUserLabels);
const mockOwnWrap = vi.mocked(getOwnCryptoGroupWrap);

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array([4, 5, 6]),
  }),
);

function plaintextMessage(overrides: Partial<Message> = {}): Message {
  return makeMessage({
    senderAuthSub: VIEWER.sub,
    contentEnvelope: buildPlaintextEnvelope({
      kind: "demo_note",
      subject: "Sent subject",
      body: "Line one\nLine two",
      actionUrl: "https://example.test/open",
      data: { ticket: 42 },
    }),
    ...overrides,
  });
}

function renderPage(id = MESSAGE_ID, query: Record<string, string | string[] | undefined> = {}) {
  return OutboxDetailPage({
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
  mockGetOutboxItem.mockResolvedValue(makeOutboxDetail({ message: plaintextMessage() }));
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
      ["sub-peer", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
      ["sub-admin", { label: "Admin User", admin: true, canReply: true, username: "admin" }],
      ["sub-viewer", { label: "You", admin: false, canReply: true, username: "viewer" }],
    ]),
  );
});

describe("OutboxDetailPage", () => {
  it("prompts signed-out visitors, shows not-configured state, and handles missing token", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(mockGetOutboxItem).not.toHaveBeenCalled();
    signedOut.unmount();

    mockConfigured.mockReturnValue(false);
    const unconfigured = render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
    unconfigured.unmount();

    mockConfigured.mockReturnValue(true);
    mockToken.mockResolvedValueOnce(null);
    render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
  });

  it("renders decoded content, group/thread links, deliveries, summaries, and retry only for sender", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: plaintextMessage({ groupId: "g1" }),
        deliveries: [
          makeDelivery({
            recipientAuthSub: "sub-peer",
            state: "read",
            readAt: 1_700_000_010,
          }),
          makeDelivery({
            recipientAuthSub: "sub-admin",
            state: "archived",
            archivedAt: 1_700_000_020,
            deletedAt: 1_700_000_030,
          }),
          makeDelivery({ recipientAuthSub: "sub-viewer", state: "unread" }),
        ],
        group: {
          id: "g1",
          label: "team",
          kind: "room",
          displayName: "Team Room",
          contentProtection: "plaintext",
          postPolicy: "members",
          memberVisibility: "members",
        },
        thread: {
          id: "t1",
          label: "topic",
          rootMessageId: "m1",
          contentProtection: "plaintext",
          replyCount: 2,
        },
        fanout: {
          state: "failed",
          audienceKind: "group",
          groupId: "g1",
          membershipVersion: 2,
          recipientLimit: 100,
          targetCount: 50,
          deliveredCount: 20,
          attempts: 3,
          lastError: "db_busy",
          failedAt: 1_700_000_030,
        },
        deliveriesHasMore: true,
        nextDeliveriesCursor: "dnext",
      }),
    );

    const { container } = render(await renderPage());
    expect(mockGetOutboxItem).toHaveBeenCalledWith("session-token", MESSAGE_ID, {});
    expect(mockLabels).toHaveBeenCalledWith(
      ["sub-peer", "sub-admin", "sub-viewer"],
      { sub: VIEWER.sub, username: VIEWER.username },
    );
    expect(screen.getByRole("link", { name: "Outbox" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("heading", { name: "Sent subject" })).toBeInTheDocument();
    expect(screen.getByText("Line one Line two")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open link" })).toHaveAttribute(
      "href",
      "https://example.test/open",
    );
    expect(screen.getByText(/"ticket": 42/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Team Room" })).toHaveAttribute(
      "href",
      "/messages/conversations/g1",
    );
    expect(screen.getByRole("link", { name: "Topic Thread" })).toHaveAttribute(
      "href",
      "/messages/threads/t1",
    );

    const deliveriesSection = screen
      .getByRole("heading", { name: "Deliveries" })
      .closest("section")!;
    expect(within(deliveriesSection).getByText("Peer User")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("You")).toBeInTheDocument();
    const adminCard = within(deliveriesSection).getByText("Admin User").closest("li")!;
    expect(within(adminCard).getByText("Admin")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("Read at")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("Archived at")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("Deleted at")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText(/Total 1 · Unread 1/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "More deliveries" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}?deliveriesCursor=dnext`,
    );

    const fanoutSection = screen
      .getByRole("heading", { name: "Fan-out" })
      .closest("section")!;
    expect(within(fanoutSection).getByText(/Failed · Group snapshot · 20 of 50/)).toBeInTheDocument();
    expect(within(fanoutSection).getByText("db_busy")).toBeInTheDocument();
    expect(within(fanoutSection).getByText("Membership version")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Refresh progress" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
    expect(
      JSON.parse(screen.getByTestId("retry-button").getAttribute("data-props") ?? "{}"),
    ).toEqual({ messageId: MESSAGE_ID, label: "Retry failed fan-out" });

    const replySection = screen
      .getByRole("heading", { name: "Reply in thread" })
      .closest("section")!;
    const replyProps = JSON.parse(
      within(replySection).getByTestId("secure-message-form").getAttribute("data-props") ?? "{}",
    );
    expect(replyProps).toMatchObject({
      effectiveProtection: "plaintext",
      sourceApp: "app",
      viewerAuthSub: VIEWER.sub,
      groupId: "g1",
      rootMessageId: MESSAGE_ID,
      submitLabel: "Post first thread reply",
      showThreadLabel: true,
      hiddenFields: {
        rootMessageId: MESSAGE_ID,
        surface: "outbox",
        reference: MESSAGE_ID,
      },
    });
    expect(replyProps.threadLabels).toEqual([{ label: "topic", displayName: "Topic Thread" }]);

    const html = container.innerHTML;
    for (const forbidden of [
      "sub-peer",
      "sub-admin",
      "sub-sender",
      "secret-idempotency-key",
      "emailJob",
      "forwardToEmail",
    ]) {
      expect(html).not.toContain(forbidden);
    }
  });

  it("renders uniform not-found, invalid cursor, and unavailable states", async () => {
    mockGetOutboxItem.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const missing = render(await renderPage());
    expect(screen.getByRole("heading", { name: "Message not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to outbox" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
    missing.unmount();

    const invalid = render(await renderPage(MESSAGE_ID, { deliveriesCursor: ["a", "b"] }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
    invalid.unmount();
    expect(mockGetOutboxItem).toHaveBeenCalledTimes(1);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetOutboxItem.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage("some-id"));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/outbox/some-id",
    );
    warn.mockRestore();
  });

  it("passes pagination cursors and shows Start over with active cursor", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: plaintextMessage(),
        deliveriesHasMore: true,
        nextDeliveriesCursor: "dnext",
      }),
    );
    render(await renderPage(MESSAGE_ID, { deliveriesCursor: "dc" }));
    expect(mockGetOutboxItem).toHaveBeenCalledWith("session-token", MESSAGE_ID, {
      deliveriesCursor: "dc",
    });
    expect(screen.getByRole("link", { name: "More deliveries" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}?deliveriesCursor=dnext`,
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
  });

  it("maps invalid_cursor from the service to the uniform page error", async () => {
    mockGetOutboxItem.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(await renderPage());
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
  });
});

describe("OutboxDetailPage fanout and E2EE states", () => {
  it("shows progress-only notices while fanout is active and suppresses reply form", async () => {
    const pending: OutboxDetail = makeOutboxDetail({
      message: plaintextMessage(),
      deliveries: [],
      fanout: {
        state: "pending",
        audienceKind: "explicit",
        recipientLimit: 100,
        targetCount: 10,
        deliveredCount: 0,
        attempts: 0,
      },
    });
    delete pending.deliverySummary;
    mockGetOutboxItem.mockResolvedValue(pending);
    const { unmount } = render(await renderPage());
    expect(screen.getByText(/Fan-out is still in progress/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Reply in thread" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("retry-button")).not.toBeInTheDocument();
    unmount();

    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: plaintextMessage({ senderAuthSub: "sub-other" }),
        deliveries: [],
        fanout: {
          state: "failed",
          audienceKind: "explicit",
          recipientLimit: 100,
          targetCount: 10,
          deliveredCount: 4,
          attempts: 5,
          lastError: "db_busy",
          failedAt: 1_700_000_020,
        },
      }),
    );
    render(await renderPage());
    expect(screen.getByText("db_busy")).toBeInTheDocument();
    expect(screen.queryByTestId("retry-button")).not.toBeInTheDocument();
    expect(screen.getByText("Only the original sender can retry this failed fan-out.")).toBeInTheDocument();
  });

  it("only shows the reply form for sender-owned non-threaded non-broadcast messages", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: plaintextMessage({ threadId: "t1" }),
      }),
    );
    const threaded = render(await renderPage());
    expect(screen.queryByRole("heading", { name: "Reply in thread" })).not.toBeInTheDocument();
    threaded.unmount();

    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: plaintextMessage({ senderAuthSub: "sub-other" }),
      }),
    );
    render(await renderPage());
    expect(screen.queryByRole("heading", { name: "Reply in thread" })).not.toBeInTheDocument();
  });

  it("renders E2EE content through browser decrypt with own wrap, or an opaque notice without it", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: makeMessage({
          contentProtection: "e2ee",
          contentEnvelope: E2EE_ENVELOPE,
          groupId: "g1",
          senderAuthSub: VIEWER.sub,
        }),
      }),
    );
    const { unmount } = render(await renderPage());
    expect(mockOwnWrap).toHaveBeenCalledWith({
      authSub: VIEWER.sub,
      groupId: "g1",
      activeMember: true,
    });
    const decrypt = screen.getByTestId("e2ee-message-content");
    const props = JSON.parse(decrypt.getAttribute("data-props") ?? "{}");
    expect(props).toMatchObject({
      envelope: E2EE_ENVELOPE,
      sourceApp: "app",
      groupId: "g1",
      viewerAuthSub: VIEWER.sub,
    });
    expect(props.ownWrap).not.toHaveProperty("createdAt");
    expect(screen.queryByRole("heading", { name: "Sent subject" })).not.toBeInTheDocument();
    unmount();

    mockOwnWrap.mockReturnValueOnce(null);
    render(await renderPage());
    expect(screen.queryByTestId("e2ee-message-content")).not.toBeInTheDocument();
    expect(
      screen.getByText("Encrypted message — open with an encryption key setup to decrypt."),
    ).toBeInTheDocument();
  });
});
