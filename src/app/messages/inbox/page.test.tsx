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
    listInbox: vi.fn(),
  };
});
vi.mock("../labels", () => ({ resolveUserLabels: vi.fn() }));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  isMessageConfigured,
  listInbox,
} from "@/lib/message-client";
import {
  makeAppUser,
  makeDelivery,
  makeMessage,
  makeServiceMessage,
  VIEWER,
} from "@/test/message-fixtures";
import { resolveUserLabels } from "../labels";
import MessagesInboxPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockListInbox = vi.mocked(listInbox);
const mockLabels = vi.mocked(resolveUserLabels);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return MessagesInboxPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockListInbox.mockResolvedValue({ items: [] });
  mockLabels.mockResolvedValue(new Map());
});

describe("MessagesInboxPage", () => {
  it("prompts signed-out visitors and does not fetch", async () => {
    mockUser.mockResolvedValue(null);
    render(await renderPage());
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockListInbox).not.toHaveBeenCalled();
  });

  it("shows a not-configured state without fetching", async () => {
    mockConfigured.mockReturnValue(false);
    render(await renderPage());
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
    expect(mockListInbox).not.toHaveBeenCalled();
  });

  it("renders the empty active inbox and marks Inbox as the active tab", async () => {
    render(await renderPage());
    expect(screen.getByRole("link", { name: "Flat inbox" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(screen.getByText("No messages.")).toBeInTheDocument();
    expect(mockListInbox).toHaveBeenCalledWith("session-token", {
      state: "active",
      limit: 20,
    });
  });

  it("renders list cards with resolved labels, Admin badges only for user senders, and pagination", async () => {
    mockListInbox.mockResolvedValue({
      items: [
        {
          delivery: makeDelivery({ id: "d-1", state: "unread" }),
          message: makeMessage({
            senderKind: "user",
            senderAuthSub: "sub-admin",
            contentProtection: "managed",
          }),
        },
        {
          delivery: makeDelivery({ id: "d-2", state: "read" }),
          message: makeServiceMessage({
            sourceApp: "app",
            contentProtection: "plaintext",
          }),
        },
      ],
      nextCursor: "cursor-2",
    });
    mockLabels.mockResolvedValue(
      new Map([
        [
          "sub-admin",
          { label: "Admin User", admin: true, canReply: true, username: "admin" },
        ],
      ]),
    );

    render(await renderPage());
    expect(mockLabels).toHaveBeenCalledWith(["sub-admin"], {
      sub: VIEWER.sub,
      username: VIEWER.username,
    });
    const cards = screen.getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText("Admin User")).toBeInTheDocument();
    expect(within(cards[0]!).getByText("Admin")).toBeInTheDocument();
    expect(within(cards[0]!).getByText("Message — open to view").tagName).toBe("STRONG");
    expect(within(cards[0]!).getByRole("link")).toHaveAttribute("href", "/messages/inbox/d-1");
    expect(within(cards[0]!).getByText(/Managed encryption/)).toBeInTheDocument();
    expect(within(cards[1]!).getByText("System (app)")).toBeInTheDocument();
    expect(within(cards[1]!).queryByText("Admin")).not.toBeInTheDocument();
    expect(within(cards[1]!).getByText("Message — open to view").tagName).not.toBe("STRONG");
    expect(within(cards[1]!).getByText(/Plaintext/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/messages/inbox?cursor=cursor-2",
    );
    expect(screen.queryByRole("link", { name: "Previous" })).not.toBeInTheDocument();
  });

  it("normalizes archived state and sends the top cursor only", async () => {
    mockListInbox.mockResolvedValue({ items: [], nextCursor: "cursor-3" });
    const view = await renderPage({
      state: "archived",
      cursor: ["cursor-1", "cursor-2"],
    });
    const { container } = render(view);
    expect(mockListInbox).toHaveBeenCalledWith("session-token", {
      state: "archived",
      limit: 20,
      cursor: "cursor-2",
    });
    expect(screen.getByRole("heading", { name: "Archived" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/messages/inbox?state=archived&cursor=cursor-1",
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/messages/inbox?state=archived&cursor=cursor-1&cursor=cursor-2&cursor=cursor-3",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/inbox?state=archived",
    );
    expect(container).toBeInTheDocument();
  });

  it.each([["all"], ["unknown"], [["archived"]]])(
    "normalizes state %j to active",
    async (state) => {
      mockListInbox.mockResolvedValue({ items: [] });
      render(await renderPage({ state }));
      expect(mockListInbox).toHaveBeenCalledWith("session-token", {
        state: "active",
        limit: 20,
      });
      expect(screen.getByRole("link", { name: "Flat inbox" })).toHaveAttribute(
        "href",
        "/messages/inbox",
      );
    },
  );

  it("recovers from invalid cursor stacks and service invalid_cursor errors", async () => {
    const { unmount } = render(
      await renderPage({ cursor: ["x".repeat(257)] }),
    );
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(mockListInbox).not.toHaveBeenCalled();
    unmount();

    mockListInbox.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(await renderPage({ state: "archived", cursor: "bad" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/inbox?state=archived",
    );
  });

  it("shows unavailable state with a reload link on service failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockListInbox.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage({ cursor: "cursor-1" }));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/inbox?cursor=cursor-1",
    );
    expect(warn).toHaveBeenCalledWith(
      "[server] inbox list failed: source=message status=503 code=unavailable",
    );
    warn.mockRestore();
  });

  it("logs and tolerates label resolution degradation", async () => {
    mockListInbox.mockResolvedValue({
      items: [
        {
          delivery: makeDelivery({ id: "d-1" }),
          message: makeMessage({ senderAuthSub: "sub-sender" }),
        },
      ],
    });
    mockLabels.mockResolvedValue(
      new Map([["sub-sender", { label: "App user", admin: false, canReply: false }]]),
    );
    render(await renderPage());
    expect(screen.getByText("App user")).toBeInTheDocument();
    expect(screen.queryByText("Admin")).not.toBeInTheDocument();
  });
});
