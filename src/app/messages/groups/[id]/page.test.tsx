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
    getGroup: vi.fn(),
    listGroupMembers: vi.fn(),
    listGroupMessages: vi.fn(),
    getAddress: vi.fn(),
  };
});
vi.mock("../../labels", () => ({ resolveUserLabels: vi.fn() }));
vi.mock("./member-manager", () => ({
  MemberManager: (props: { groupId: string }) => (
    <div data-testid="member-manager" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./group-settings-form", () => ({
  GroupSettingsForm: (props: Record<string, unknown>) => (
    <div data-testid="group-settings" data-props={JSON.stringify(props)} />
  ),
}));
vi.mock("./group-send-form", () => ({
  GroupSendForm: (props: Record<string, unknown>) => (
    <div data-testid="group-send" data-props={JSON.stringify(props)} />
  ),
}));

import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  getAddress,
  getGroup,
  isMessageConfigured,
  listGroupMembers,
  listGroupMessages,
} from "@/lib/message-client";
import { MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import { makeAppUser } from "@/test/message-fixtures";
import { resolveUserLabels } from "../../labels";
import MessageGroupDetailPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockGetGroup = vi.mocked(getGroup);
const mockMembers = vi.mocked(listGroupMembers);
const mockMessages = vi.mocked(listGroupMessages);
const mockAddress = vi.mocked(getAddress);
const mockLabels = vi.mocked(resolveUserLabels);

const GROUP_ID = "44444444-4444-4444-8444-444444444444";

function group(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP_ID,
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

function renderPage(query: Record<string, string | string[] | undefined> = {}) {
  return MessageGroupDetailPage({
    params: Promise.resolve({ id: GROUP_ID }),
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
          defaultForwardToEmail: true,
        },
      ],
      threads: [{ label: "topic", displayName: "Topic Thread", defaultForwardToEmail: false }],
    }),
  );
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockGetGroup.mockResolvedValue({ group: group() });
  mockMembers.mockResolvedValue({
    members: [{ authSub: "sub-peer", role: "owner", addedAt: 1_700_000_005 }],
    nextCursor: "mem-next",
  });
  mockMessages.mockResolvedValue({
    messages: [
      {
        message: {
          id: "m1",
          sourceApp: "app",
          senderPrincipal: "user:sub-sender",
          senderAuthSub: "sub-sender",
          senderKind: "user",
          kind: "demo_note",
          subject: "Group hello",
          body: "Body",
          idempotencyKey: "secret-key",
          createdAt: 1_700_000_000,
          groupId: GROUP_ID,
          threadId: "thread-1",
        },
        delivery: {
          id: "d1",
          state: "unread",
          createdAt: 1_700_000_000,
          updatedAt: 1_700_000_000,
        },
        thread: { id: "thread-1", label: "topic", rootMessageId: "m1" },
      },
    ],
    nextCursor: "msg-next",
  });
  mockAddress.mockResolvedValue({
    address: "viewer@example.test",
    verified: true,
    forwardToEmail: true,
  });
  mockLabels.mockResolvedValue(
    new Map([
      ["sub-peer", { label: "Peer User", admin: false, canReply: true, username: "peer" }],
      ["sub-sender", { label: "Sender User", admin: true, canReply: true, username: "sender" }],
    ]),
  );
});

describe("MessageGroupDetailPage", () => {
  it("handles signed-out, unconfigured, missing-group, and invalid cursor states", async () => {
    mockUser.mockResolvedValueOnce(null);
    const signedOut = render(await renderPage());
    expect(screen.getByText("Sign in to view your groups.")).toBeInTheDocument();
    signedOut.unmount();

    mockConfigured.mockReturnValueOnce(false);
    const off = render(await renderPage());
    expect(screen.getByText("Messages are not configured for this deployment.")).toBeInTheDocument();
    off.unmount();

    mockGetGroup.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    const missing = render(await renderPage());
    expect(screen.getByText("This group is not available.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to groups" })).toHaveAttribute(
      "href",
      "/messages/groups",
    );
    missing.unmount();

    mockGetGroup.mockClear();
    const badCursor = render(await renderPage({ cursor: ["a", "b"] }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(mockGetGroup).not.toHaveBeenCalled();
    badCursor.unmount();
  });

  it("renders owner directory, member rows, thread links, pagination, and forwarding-gated send form", async () => {
    const { container } = render(
      await renderPage({ cursor: "msg-c", membersCursor: "mem-c" }),
    );
    expect(mockGetGroup).toHaveBeenCalledWith("session-token", "member", GROUP_ID);
    expect(mockMembers).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 50,
      cursor: "mem-c",
    });
    expect(mockMessages).toHaveBeenCalledWith("session-token", "member", GROUP_ID, {
      limit: 20,
      cursor: "msg-c",
    });
    expect(mockLabels).toHaveBeenCalledWith(
      ["sub-sender", "sub-peer"],
      { sub: "sub-viewer", username: "viewer" },
    );
    expect(screen.getByRole("heading", { name: "Team Room" })).toBeInTheDocument();
    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(screen.getByText("Peer User")).toBeInTheDocument();
    expect(screen.getByText("@peer")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Thread: Topic Thread/ })).toHaveAttribute(
      "href",
      "/messages/threads/thread-1",
    );
    expect(screen.getByRole("link", { name: "More members" })).toHaveAttribute(
      "href",
      `/messages/groups/${GROUP_ID}?cursor=msg-c&membersCursor=mem-next`,
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      `/messages/groups/${GROUP_ID}?cursor=msg-next&membersCursor=mem-c`,
    );
    expect(
      JSON.parse(screen.getByTestId("member-manager").getAttribute("data-props") ?? "{}"),
    ).toEqual({ groupId: GROUP_ID });
    expect(
      JSON.parse(screen.getByTestId("group-settings").getAttribute("data-props") ?? "{}"),
    ).toMatchObject({ groupId: GROUP_ID, postPolicy: "members", memberLimit: 20, canDelete: true });
    const sendProps = JSON.parse(
      screen.getByTestId("group-send").getAttribute("data-props") ?? "{}",
    );
    expect(sendProps).toMatchObject({
      groupId: GROUP_ID,
      canForward: true,
      defaultForwardToEmail: true,
      threadOptions: [{ label: "topic", displayName: "Topic Thread" }],
    });
    expect(sendProps.initialIdempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(container.innerHTML).not.toContain("sub-peer");
    expect(container.innerHTML).not.toContain("sub-sender");
    expect(container.innerHTML).not.toContain("secret-key");
  });

  it("hides the directory and write controls for owner-only visibility and posting", async () => {
    mockGetGroup.mockResolvedValueOnce({
      group: group({ role: "member", memberVisibility: "owners", postPolicy: "owners" }),
    });
    const { container } = render(await renderPage());
    expect(mockMembers).not.toHaveBeenCalled();
    expect(mockAddress).not.toHaveBeenCalled();
    expect(screen.getByText("The member directory is hidden for this group.")).toBeInTheDocument();
    expect(
      screen.getByText("Only group owners can post in this group."),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("member-manager")).not.toBeInTheDocument();
    expect(screen.queryByTestId("group-settings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("group-send")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("sub-peer");
  });

  it("handles directory forbidden, deleted groups, and admin oversight without posting", async () => {
    mockMembers.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 403, code: "group_directory_forbidden" }),
    );
    mockGetGroup.mockResolvedValueOnce({ group: group({ deletedAt: 1_700_000_100 }) });
    const deleted = render(await renderPage());
    expect(
      screen.getByText("The member directory is hidden for this group."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/This group is deleted; history stays readable/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("member-manager")).not.toBeInTheDocument();
    expect(screen.queryByTestId("group-send")).not.toBeInTheDocument();
    deleted.unmount();

    mockUser.mockResolvedValueOnce(makeAppUser({ role: "admin" }));
    mockGetGroup.mockResolvedValueOnce({
      group: group({ role: null, memberVisibility: "owners", postPolicy: "members" }),
    });
    mockMembers.mockResolvedValueOnce({ members: [] });
    render(await renderPage());
    expect(mockGetGroup).toHaveBeenLastCalledWith("session-token", "all", GROUP_ID);
    expect(mockMembers).toHaveBeenLastCalledWith("session-token", "all", GROUP_ID, { limit: 50 });
    expect(screen.getByTestId("member-manager")).toBeInTheDocument();
    expect(screen.queryByTestId("group-send")).not.toBeInTheDocument();
  });
});
