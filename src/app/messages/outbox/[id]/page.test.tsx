import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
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

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

function renderPage(id = MESSAGE_ID) {
  return OutboxDetailPage({ params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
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
    expect(mockGetOutboxItem).toHaveBeenCalledWith("session-token", MESSAGE_ID);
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
