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
    listOutbox: vi.fn(),
  };
});

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  isMessageConfigured,
  listOutbox,
} from "@/lib/message-client";
import { makeAppUser, makeMessage } from "@/test/message-fixtures";
import OutboxPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockListOutbox = vi.mocked(listOutbox);

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return OutboxPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockListOutbox.mockResolvedValue({ items: [] });
});

describe("OutboxPage", () => {
  it("prompts signed-out visitors and shows not-configured state", async () => {
    mockUser.mockResolvedValueOnce(null);
    const { unmount } = render(await renderPage({}));
    expect(screen.getByText("Sign in to view your messages.")).toBeInTheDocument();
    expect(mockListOutbox).not.toHaveBeenCalled();
    unmount();

    mockConfigured.mockReturnValue(false);
    render(await renderPage({}));
    expect(
      screen.getByText("Messages are not configured for this deployment."),
    ).toBeInTheDocument();
    expect(mockListOutbox).not.toHaveBeenCalled();
  });

  it("lists metadata-only sent messages with links and cursor pagination", async () => {
    mockListOutbox.mockResolvedValue({
      items: [
        makeMessage({ id: "msg-1", contentProtection: "managed" }),
        makeMessage({ id: "msg-2", contentProtection: "e2ee" }),
      ],
      nextCursor: "next-2",
    });
    render(await renderPage({ cursor: "cursor-1" }));
    expect(mockListOutbox).toHaveBeenCalledWith("session-token", {
      limit: 20,
      cursor: "cursor-1",
    });
    expect(screen.getByRole("link", { name: "Outbox" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
    const first = screen.getByRole("link", { name: /Message — open to view/ });
    const second = screen.getByRole("link", { name: /Encrypted message — open to view/ });
    expect(first).toHaveAttribute("href", "/messages/outbox/msg-1");
    expect(second).toHaveAttribute("href", "/messages/outbox/msg-2");
    expect(within(first.closest("li")!).getByText(/Managed encryption/)).toBeInTheDocument();
    expect(within(second.closest("li")!).getByText(/End-to-end encrypted/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/messages/outbox?cursor=cursor-1&cursor=next-2",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
  });

  it("recovers from invalid stacks and invalid_cursor responses", async () => {
    const { unmount } = render(await renderPage({ cursor: "x".repeat(257) }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/outbox",
    );
    expect(mockListOutbox).not.toHaveBeenCalled();
    unmount();

    mockListOutbox.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(await renderPage({ cursor: "bad" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
  });

  it("shows an unavailable state with reload", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockListOutbox.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage({ cursor: "cursor-1" }));
    expect(screen.getByText("Messages are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/outbox?cursor=cursor-1",
    );
    warn.mockRestore();
  });

  it("renders an empty outbox", async () => {
    render(await renderPage({}));
    expect(screen.getByText("No sent messages.")).toBeInTheDocument();
    const list = screen.queryByRole("list");
    expect(list).not.toBeInTheDocument();
    expect(within(document.body).getByText("Sent messages")).toBeInTheDocument();
  });
});
