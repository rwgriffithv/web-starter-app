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
    getModerationStatus: vi.fn(),
    isMessageConfigured: vi.fn(),
    logMessageFailure: vi.fn(),
  };
});
vi.mock("./actions", () => ({
  dismissModerationWarningAction: vi.fn(),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getModerationStatus,
  isMessageConfigured,
  logMessageFailure,
} from "@/lib/message-client";
import MessagesLayout from "./layout";
import MessagesLoading from "./loading";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockStatus = vi.mocked(getModerationStatus);
const mockLog = vi.mocked(logMessageFailure);

beforeEach(() => {
  vi.clearAllMocks();
  mockConfigured.mockReturnValue(true);
  mockUser.mockResolvedValue({
    sub: "sub-viewer",
    username: "viewer",
    bannedUntil: null,
    banReason: null,
    name: "Viewer",
    role: "guest",
    createdAt: "2026-01-01T00:00:00Z",
  });
  mockToken.mockResolvedValue("session-token");
  mockStatus.mockResolvedValue({ activeBan: null, warnings: [] });
});

describe("messages segment layout and loading", () => {
  it("passes children through and skips status when messages are not configured", async () => {
    mockConfigured.mockReturnValue(false);
    render(await MessagesLayout({ children: <p>child content</p> }));
    expect(screen.getByText("child content")).toBeInTheDocument();
    expect(mockUser).not.toHaveBeenCalled();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("skips status when signed out", async () => {
    mockUser.mockResolvedValue(null);
    render(await MessagesLayout({ children: <p>signed out content</p> }));
    expect(screen.getByText("signed out content")).toBeInTheDocument();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("renders an active messaging ban and unacknowledged warnings above children", async () => {
    mockStatus.mockResolvedValue({
      activeBan: { bannedUntil: 1_700_086_400, reason: "Repeated spam" },
      warnings: [
        {
          id: "warning-1",
          reason: "Content violates the messaging policy.",
          createdAt: 1_700_000_000,
        },
      ],
    });
    render(await MessagesLayout({ children: <p>child content</p> }));
    expect(screen.getByText("child content")).toBeInTheDocument();
    expect(mockStatus).toHaveBeenCalledWith("session-token");
    expect(
      screen.getByRole("heading", { name: "Messaging moderation" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Messaging is restricted for your account until 2023-11-15 22:13 UTC.",
    );
    expect(screen.getByText("Reason: Repeated spam")).toBeInTheDocument();
    expect(screen.getByText("Content violates the messaging policy.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss warning" })).toBeInTheDocument();
  });

  it("omits the banner when there is no active ban or warning", async () => {
    render(await MessagesLayout({ children: <p>quiet content</p> }));
    expect(screen.getByText("quiet content")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Messaging moderation" })).not.toBeInTheDocument();
  });

  it("degrades without breaking messages when status read fails", async () => {
    const error = new MessageServiceError({ source: "message", status: 503, code: "unavailable" });
    mockStatus.mockRejectedValue(error);
    render(await MessagesLayout({ children: <p>still works</p> }));
    expect(screen.getByText("still works")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Messaging moderation" })).not.toBeInTheDocument();
    expect(mockLog).toHaveBeenCalledWith("moderation status", error);
  });

  it("renders a sensitive-data-free loading status", () => {
    const { container } = render(<MessagesLoading />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Loading messages");
    expect(container.textContent).toBe("Loading messages…");
  });
});
