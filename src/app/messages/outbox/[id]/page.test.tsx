import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    getOutboxItem: vi.fn(),
  };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./retry-button", () => ({
  FanoutRetryButton: (props: { messageId: string }) => (
    <div data-testid="retry-button" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import {
  MessageServiceError,
  getOutboxItem,
  isMessageConfigured,
} from "@/lib/message-client";
import {
  VIEWER,
  makeAppUser,
  makeDelivery,
  makeEmailJob,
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
const mockAdmin = vi.mocked(isAdmin);

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

function renderPage(id = MESSAGE_ID, query: Record<string, string | string[] | undefined> = {}) {
  return OutboxDetailPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(query),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockAdmin.mockResolvedValue(false);
  mockGetOutboxItem.mockResolvedValue(makeOutboxDetail());
  mockLabels.mockResolvedValue(
    new Map([
      ["sub-peer", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
      ["sub-admin", { label: "Admin User", admin: true, canReply: true, username: "admin" }],
      ["sub-viewer", { label: "You", admin: false, canReply: true, username: "viewer" }],
    ]),
  );
});

describe("OutboxDetailPage", () => {
  it("prompts signed-out visitors and shows not-configured state", async () => {
    mockUser.mockResolvedValueOnce(null);
    const { unmount } = render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(mockGetOutboxItem).not.toHaveBeenCalled();
    unmount();

    mockConfigured.mockReturnValue(false);
    render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
  });

  it("renders message content, recipient labels/admin badges, deliveries, and pinned email-job fields", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        message: makeMessage({
          subject: "Sent subject",
          body: "Line one\nLine two",
          actionUrl: "https://example.test/open",
          data: { ticket: 42 },
        }),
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
        emailJobs: [
          makeEmailJob({
            purpose: "forward",
            state: "failed",
            attempts: 3,
            skipReason: "email_disabled",
            lastError: "smtp_550",
            nextAttemptAt: 1_700_000_030,
            sentAt: 1_700_000_040,
          }),
        ],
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

    const deliveriesSection = screen
      .getByRole("heading", { name: "Deliveries" })
      .closest("section")!;
    expect(within(deliveriesSection).getByText("Peer User")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("You")).toBeInTheDocument();
    const adminCard = within(deliveriesSection)
      .getByText("Admin User")
      .closest("li")!;
    expect(within(adminCard).getByText("Admin")).toBeInTheDocument();
    const peerCard = within(deliveriesSection).getByText("Peer User").closest("li")!;
    expect(within(peerCard).queryByText("Admin")).not.toBeInTheDocument();
    expect(within(deliveriesSection).getAllByText(/UTC/).length).toBeGreaterThan(0);
    expect(within(deliveriesSection).getByText("Read at")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("Archived at")).toBeInTheDocument();
    expect(within(deliveriesSection).getByText("Deleted at")).toBeInTheDocument();

    const jobsSection = screen
      .getByRole("heading", { name: "Email jobs" })
      .closest("section")!;
    for (const label of [
      "Purpose",
      "State",
      "Attempts",
      "Skip reason",
      "Last error",
      "Next attempt",
      "Sent",
      "Created",
      "Updated",
    ]) {
      expect(within(jobsSection).getByText(label)).toBeInTheDocument();
    }
    expect(within(jobsSection).getByText("forward")).toBeInTheDocument();
    expect(within(jobsSection).getByText("failed")).toBeInTheDocument();
    expect(within(jobsSection).getByText("3")).toBeInTheDocument();
    expect(within(jobsSection).getByText("email_disabled")).toBeInTheDocument();
    expect(within(jobsSection).getByText("smtp_550")).toBeInTheDocument();

    const html = container.innerHTML;
    for (const forbidden of [
      "sub-peer",
      "sub-admin",
      "sub-viewer",
      "sub-sender",
      "secret-idempotency-key",
      "job-secret-id",
      "leasedUntil",
      "authSub",
      "deliveryId",
      "senderPrincipal",
      "senderAuthSub",
      "recipientAuthSub",
    ]) {
      expect(html).not.toContain(forbidden);
    }
  });

  it("renders uniform not-found and unavailable states", async () => {
    mockGetOutboxItem.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const { unmount } = render(await renderPage());
    expect(screen.getByRole("heading", { name: "Message not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to outbox" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
    unmount();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetOutboxItem.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage("some-id"));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/outbox/some-id",
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});


describe("OutboxDetailPage pagination, fanout progress, and admin retry", () => {
  it("rejects malformed page query cursors before calling the service", async () => {
    render(await renderPage(MESSAGE_ID, { deliveriesCursor: ["a", "b"] }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
    expect(mockGetOutboxItem).not.toHaveBeenCalled();
  });

  it("passes pagination cursors and renders cursor-preserving next links plus summaries", async () => {
    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        deliveriesHasMore: true,
        emailJobsHasMore: true,
        nextDeliveriesCursor: "dnext",
        nextEmailJobsCursor: "enext",
        fanout: {
          state: "sending",
          audienceKind: "group",
          groupId: "g1",
          membershipVersion: 2,
          recipientLimit: 100,
          targetCount: 50,
          deliveredCount: 20,
          attempts: 1,
        },
        group: {
          id: "g1",
          label: "team",
          kind: "list",
          postPolicy: "owners",
          memberVisibility: "owners",
        },
        thread: { id: "t1", label: "topic", rootMessageId: "m1" },
      }),
    );
    render(
      await renderPage(MESSAGE_ID, { deliveriesCursor: "dc", emailJobsCursor: "ec" }),
    );
    expect(mockGetOutboxItem).toHaveBeenCalledWith("session-token", MESSAGE_ID, {
      deliveriesCursor: "dc",
      emailJobsCursor: "ec",
    });
    expect(screen.getByRole("link", { name: "More deliveries" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}?deliveriesCursor=dnext&emailJobsCursor=ec`,
    );
    expect(screen.getByRole("link", { name: "More email jobs" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}?deliveriesCursor=dc&emailJobsCursor=enext`,
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}`,
    );
    expect(screen.getByText(/Total 1 · Unread 1/)).toBeInTheDocument();
    expect(screen.getByText(/Total 1 · Pending 0/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "team" })).toHaveAttribute(
      "href",
      "/messages/groups/g1",
    );
    expect(screen.getByRole("link", { name: "topic" })).toHaveAttribute(
      "href",
      "/messages/threads/t1",
    );
    expect(
      screen.getByText(/Sending · Group snapshot · 20 of 50 deliveries/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Refresh progress" })).toHaveAttribute(
      "href",
      `/messages/outbox/${MESSAGE_ID}?deliveriesCursor=dc&emailJobsCursor=ec`,
    );
    expect(mockAdmin).not.toHaveBeenCalled();
  });

  it("shows progress-only empty states while fanout is active and admin retry once failed", async () => {
    const pendingOutbox = makeOutboxDetail({
      deliveries: [],
      emailJobs: [],
      fanout: {
        state: "pending",
        audienceKind: "explicit",
        recipientLimit: 100,
        targetCount: 10,
        deliveredCount: 0,
        attempts: 0,
      },
    });
    delete pendingOutbox.deliverySummary;
    delete pendingOutbox.emailJobSummary;
    mockGetOutboxItem.mockResolvedValue(pendingOutbox);
    const pending = render(await renderPage());
    expect(
      screen.getByText(/Fan-out is still in progress; deliveries will appear/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Email jobs will appear as fan-out creates deliveries/)).toBeInTheDocument();
    pending.unmount();

    mockGetOutboxItem.mockResolvedValue(
      makeOutboxDetail({
        deliveries: [],
        emailJobs: [],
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
    mockAdmin.mockResolvedValueOnce(true);
    const admin = render(await renderPage());
    expect(screen.getByText("db_busy")).toBeInTheDocument();
    expect(
      JSON.parse(screen.getByTestId("retry-button").getAttribute("data-props") ?? "{}"),
    ).toEqual({ messageId: MESSAGE_ID });
    admin.unmount();

    mockAdmin.mockResolvedValueOnce(false);
    render(await renderPage());
    expect(screen.queryByTestId("retry-button")).not.toBeInTheDocument();
    expect(
      screen.getByText(/An admin can retry this failed fan-out/),
    ).toBeInTheDocument();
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
