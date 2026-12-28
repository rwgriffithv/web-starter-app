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
    isMessageConfigured: vi.fn(),
    listGroups: vi.fn(),
    logMessageFailure: vi.fn(),
  };
});
vi.mock("@/lib/message-labels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-labels")>();
  return {
    ...actual,
    getMessageLabelCatalog: vi.fn(),
  };
});

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  isMessageConfigured,
  listGroups,
  logMessageFailure,
  type MessageGroup,
} from "@/lib/message-client";
import { getMessageLabelCatalog, type MessageLabelCatalog } from "@/lib/message-labels";
import { makeAppUser } from "@/test/message-fixtures";
import ConversationsPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockListGroups = vi.mocked(listGroups);
const mockLogFailure = vi.mocked(logMessageFailure);
const mockCatalog = vi.mocked(getMessageLabelCatalog);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "general",
      displayName: "General",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
  ],
  threads: [{ label: "topic", displayName: "Topic Thread" }],
};

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: "g1",
    label: "general",
    displayName: "General chat",
    contentProtection: "plaintext",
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

function renderPage(params: Record<string, string | string[] | undefined> = {}) {
  return ConversationsPage({ searchParams: Promise.resolve(params) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockCatalog.mockReturnValue(catalog);
  mockListGroups.mockResolvedValue({ groups: [] });
});

describe("ConversationsPage", () => {
  it("prompts signed-out visitors and missing sessions without fetching", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view your conversations.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(mockListGroups).not.toHaveBeenCalled();
    signedOut.unmount();

    mockToken.mockResolvedValueOnce(null);
    render(await renderPage());
    expect(screen.getByText("Sign in to view your conversations.")).toBeInTheDocument();
    expect(mockListGroups).not.toHaveBeenCalled();
  });

  it("shows unconfigured and invalid cursor states without listing", async () => {
    mockConfigured.mockReturnValueOnce(false);
    const off = render(await renderPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    expect(mockListGroups).not.toHaveBeenCalled();
    off.unmount();

    const invalid = render(await renderPage({ cursor: "x".repeat(257) }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages",
    );
    expect(mockListGroups).not.toHaveBeenCalled();
    invalid.unmount();

    mockListGroups.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(await renderPage({ cursor: "bad-cursor" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(mockListGroups).toHaveBeenCalledWith("session-token", {
      scope: "member",
      limit: 20,
      cursor: "bad-cursor",
    });
  });

  it("shows a safe unavailable state and logs failures", async () => {
    mockListGroups.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage());
    expect(
      screen.getByText("The message service is unavailable. Try again shortly."),
    ).toBeInTheDocument();
    expect(mockLogFailure).toHaveBeenCalledWith("conversation list", expect.any(MessageServiceError));
  });

  it("renders empty state, New copy, and no group creation form", async () => {
    const { container } = render(await renderPage());
    expect(mockListGroups).toHaveBeenCalledWith("session-token", {
      scope: "member",
      limit: 20,
    });
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute(
      "href",
      "/messages/settings",
    );
    expect(screen.getByRole("link", { name: "Inbox" })).toHaveAttribute(
      "href",
      "/messages/inbox",
    );
    expect(screen.getByText(/New conversation starts a direct message or group/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "New conversation" })).toHaveAttribute(
      "href",
      "/messages/new",
    );
    expect(screen.getByText("No conversations yet.")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Create a general conversation" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create conversation" })).not.toBeInTheDocument();
    expect(
      screen.queryByText("No general conversation labels are configured."),
    ).not.toBeInTheDocument();
    expect(container.querySelector('[data-testid="create-conversation-form"]')).toBeNull();
    expect(container.innerHTML).not.toContain("/messages/groups");
  });

  it("renders conversation rows with protection, role, created date, deleted state, and cursor pagination", async () => {
    const withoutCount = group({
      id: "g-2",
      displayName: "",
      label: "general",
      deletedAt: 1_700_000_500,
      role: null,
    });
    delete withoutCount.memberCount;
    mockListGroups.mockResolvedValue({
      groups: [
        group({
          id: "g/1",
          displayName: "Launch Plan",
          contentProtection: "e2ee",
          role: "owner",
          memberCount: 4,
        }),
        withoutCount,
      ],
      nextCursor: "next-cursor",
    });
    const { container } = render(
      await renderPage({ cursor: ["cursor-1", "cursor-2"] }),
    );
    expect(mockListGroups).toHaveBeenCalledWith("session-token", {
      scope: "member",
      limit: 20,
      cursor: "cursor-2",
    });
    const links = [
      ...container.querySelectorAll("li.message-card a.message-card-link"),
    ];
    expect(links[0]).toHaveAttribute("href", "/messages/g%2F1");
    expect(links[0]).toHaveTextContent("Launch Plan");
    expect(links[0]).toHaveTextContent("End-to-end encrypted");
    expect(links[0]).toHaveTextContent("Owner");
    expect(links[0]).toHaveTextContent("4 members");
    expect(links[0]).toHaveTextContent("2023-11-14 22:13 UTC");
    expect(links[1]).toHaveTextContent("General");
    expect(links[1]).toHaveTextContent("Deleted");
    expect(links[1]).toHaveTextContent("Member");
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/messages?cursor=cursor-1",
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/messages?cursor=cursor-1&cursor=cursor-2&cursor=next-cursor",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages",
    );
    expect(container.innerHTML).not.toContain("authSub");
    expect(container.innerHTML).not.toContain("auth_sub");
  });
});
