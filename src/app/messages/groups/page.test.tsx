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
    listGroups: vi.fn(),
  };
});
vi.mock("./create-group-form", () => ({
  GroupCreateForm: (props: { options: Array<{ label: string }> }) => (
    <div data-testid="create-form" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  isMessageConfigured,
  listGroups,
} from "@/lib/message-client";
import { MESSAGE_GROUP_NON_ADMIN_CAP_KEY, MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { makeAppUser } from "@/test/message-fixtures";
import MessageGroupsPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockList = vi.mocked(listGroups);

function group(overrides: Record<string, unknown> = {}) {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    label: "team",
    kind: "room" as const,
    postPolicy: "members" as const,
    memberVisibility: "members" as const,
    memberLimit: 20,
    memberCount: 3,
    membershipVersion: 1,
    role: "owner" as const,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function renderPage(cursor?: string | string[]) {
  return MessageGroupsPage({ searchParams: Promise.resolve(cursor === undefined ? {} : { cursor }) });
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
          memberLimit: 12,
        },
        {
          label: "announce",
          displayName: "Announcements",
          kind: "list",
          postPolicy: "owners",
          memberVisibility: "owners",
          createPolicy: "admin",
          defaultForwardToEmail: true,
        },
      ],
      threads: [],
    }),
  );
  config.set(MESSAGE_GROUP_NON_ADMIN_CAP_KEY, "25");
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockList.mockResolvedValue({ groups: [group()] });
});

describe("MessageGroupsPage", () => {
  it("prompts signed-out users and shows unconfigured state", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view your groups.")).toBeInTheDocument();
    expect(mockList).not.toHaveBeenCalled();
    signedOut.unmount();

    mockConfigured.mockReturnValueOnce(false);
    render(await renderPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
  });

  it("renders group rows, pagination links, and policy-filtered create options for guests", async () => {
    mockList.mockResolvedValueOnce({
      groups: [
        group(),
        group({
          id: "g2",
          label: "unknown",
          deletedAt: 1_700_000_050,
          role: "member",
          memberCount: undefined,
        }),
      ],
      nextCursor: "n1",
    });
    const { container } = render(await renderPage(["old", "top"]));
    expect(mockList).toHaveBeenCalledWith("session-token", {
      scope: "member",
      limit: 20,
      cursor: "top",
    });
    expect(screen.getByRole("link", { name: /Team Room/ })).toHaveAttribute(
      "href",
      "/messages/groups/44444444-4444-4444-8444-444444444444",
    );
    expect(screen.getByText("Deleted")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/messages/groups?cursor=old&cursor=top&cursor=n1",
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href",
      "/messages/groups?cursor=old",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/messages/groups",
    );
    const options = JSON.parse(
      screen.getByTestId("create-form").getAttribute("data-props") ?? "{}",
    ).options as Array<Record<string, unknown>>;
    expect(options.map((option) => option.label)).toEqual(["team"]);
    expect(options[0]).toMatchObject({
      displayName: "Team Room",
      defaultMemberLimit: 12,
      kindLabel: "Room",
    });
    expect(container.innerHTML).not.toContain("authSub");
  });

  it("lets admins see all groups and admin-only labels", async () => {
    mockUser.mockResolvedValueOnce(makeAppUser({ role: "admin" }));
    render(await renderPage());
    expect(mockList).toHaveBeenCalledWith("session-token", { scope: "all", limit: 20 });
    const options = JSON.parse(
      screen.getByTestId("create-form").getAttribute("data-props") ?? "{}",
    ).options as Array<Record<string, unknown>>;
    expect(options.map((option) => option.label)).toEqual(["team", "announce"]);
    expect(options[1]?.defaultMemberLimit).toBe(20);
  });

  it("maps invalid cursors and service failures", async () => {
    const bad = render(await renderPage(["a", ""]));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(mockList).not.toHaveBeenCalled();
    bad.unmount();

    mockList.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    const invalid = render(await renderPage());
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    invalid.unmount();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockList.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage("abc"));
    expect(screen.getByText("Groups are unavailable right now.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Reload" })).toHaveAttribute(
      "href",
      "/messages/groups?cursor=abc",
    );
    warn.mockRestore();
  });
});
