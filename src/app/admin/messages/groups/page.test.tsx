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
  getSessionToken: vi.fn(),
  isAdmin: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    isMessageConfigured: vi.fn(),
    listGroups: vi.fn(),
    listFanoutJobs: vi.fn(),
  };
});

import { getSessionToken, isAdmin } from "@/lib/auth";
import {
  MessageServiceError,
  isMessageConfigured,
  listFanoutJobs,
  listGroups,
  type FanoutAdminJob,
  type MessageGroup,
} from "@/lib/message-client";
import { MESSAGE_NOT_CONFIGURED_MESSAGE } from "@/app/messages/error-message";
import { MESSAGE_GROUP_NON_ADMIN_CAP_KEY, MESSAGE_LABELS_CONFIG_KEY } from "@/lib/message-labels";
import AdminMessageGroupsPage from "./page";

const mockAdmin = vi.mocked(isAdmin);
const mockToken = vi.mocked(getSessionToken);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockListGroups = vi.mocked(listGroups);
const mockListFanout = vi.mocked(listFanoutJobs);

const GROUP_ID = "44444444-4444-4444-8444-444444444444";

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "list",
    displayName: "Team",
    contentProtection: "managed",
    postPolicy: "owners",
    memberVisibility: "owners",
    memberLimit: 50,
    memberCount: 4,
    membershipVersion: 2,
    role: null,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
    ...overrides,
  };
}

function fanoutJob(overrides: Partial<FanoutAdminJob> = {}): FanoutAdminJob {
  return {
    messageId: "77777777-7777-4777-8777-777777777777",
    audienceKind: "group",
    groupId: GROUP_ID,
    state: "failed",
    membershipVersion: 2,
    targetCount: 100,
    deliveredCount: 40,
    attempts: 5,
    lastError: "db_busy",
    failedAt: 1_700_000_020,
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_020,
    ...overrides,
  };
}

function renderPage(searchParams: Record<string, string | string[] | undefined> = {}) {
  return AdminMessageGroupsPage({ searchParams: Promise.resolve(searchParams) });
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
          kind: "list",
          postPolicy: "owners",
          memberVisibility: "owners",
          createPolicy: "users",
          defaultForwardToEmail: false,
        },
      ],
      threads: [],
    }),
  );
  config.set(MESSAGE_GROUP_NON_ADMIN_CAP_KEY, "25");
  mockAdmin.mockResolvedValue(true);
  mockToken.mockResolvedValue("session-token");
  mockConfigured.mockReturnValue(true);
  mockListGroups.mockResolvedValue({ groups: [group()] });
  mockListFanout.mockResolvedValue({ jobs: [fanoutJob()] });
});

describe("AdminMessageGroupsPage", () => {
  it("requires admin and handles unconfigured or missing-session states", async () => {
    mockAdmin.mockResolvedValueOnce(false);
    const denied = render(await renderPage());
    expect(screen.getByText("Unauthorized.")).toBeInTheDocument();
    expect(mockListGroups).not.toHaveBeenCalled();
    denied.unmount();

    mockConfigured.mockReturnValueOnce(false);
    const off = render(await renderPage());
    expect(screen.getByText(MESSAGE_NOT_CONFIGURED_MESSAGE)).toBeInTheDocument();
    expect(mockListGroups).not.toHaveBeenCalled();
    off.unmount();

    mockToken.mockResolvedValueOnce(null);
    render(await renderPage());
    expect(screen.getByText("Sign in as an admin to view message groups.")).toBeInTheDocument();
    expect(mockListGroups).not.toHaveBeenCalled();
  });

  it("renders catalog metadata, read-only group rows, and failed fanout discovery without retry controls", async () => {
    mockListGroups.mockResolvedValueOnce({
      groups: [
        group(),
        (() => {
          const missing = group({
            id: "other-id",
            label: "unknown-label",
            kind: "direct",
            contentProtection: "e2ee",
            memberVisibility: "members",
            postPolicy: "members",
            deletedAt: 1_700_000_050,
          });
          delete missing.memberCount;
          return missing;
        })(),
      ],
      nextCursor: "gnext",
    });
    mockListFanout.mockResolvedValueOnce({
      jobs: [
        fanoutJob(),
        (() => {
          const explicit = fanoutJob({
            messageId: "88888888-8888-4888-8888-888888888888",
            audienceKind: "explicit",
          });
          delete explicit.groupId;
          delete explicit.membershipVersion;
          delete explicit.lastError;
          delete explicit.failedAt;
          return explicit;
        })(),
      ],
      nextCursor: "fnext",
    });
    const { container } = render(await renderPage());
    expect(mockListGroups).toHaveBeenCalledWith("session-token", {
      scope: "all",
      limit: 50,
      includeDeleted: true,
    });
    expect(mockListFanout).toHaveBeenCalledWith({ limit: 20, state: "failed" });
    expect(screen.getByText(/1 group labels, 0 thread labels/)).toBeInTheDocument();
    expect(screen.getByText(/non-admin member cap 25/)).toBeInTheDocument();
    expect(screen.getByText(/Admin reads are read-only/)).toBeInTheDocument();

    const groupCard = screen.getByRole("link", { name: /Team Room/ });
    expect(groupCard).toHaveAttribute("href", `/messages/conversations/${GROUP_ID}`);
    expect(groupCard).toHaveTextContent("List");
    expect(groupCard).toHaveTextContent("Managed encryption");
    expect(groupCard).toHaveTextContent("team");
    expect(groupCard).toHaveTextContent("Owners only");
    expect(groupCard).toHaveTextContent("4 members");
    expect(groupCard).toHaveTextContent("limit 50");
    const otherCard = screen.getByRole("link", { name: /unknown-label/ });
    expect(otherCard).toHaveTextContent("Direct");
    expect(otherCard).toHaveTextContent("End-to-end encrypted");
    expect(otherCard).toHaveTextContent("Deleted");
    expect(otherCard).toHaveTextContent("limit 50");
    expect(screen.getByRole("link", { name: /More groups/ })).toHaveAttribute(
      "href",
      "/admin/messages/groups?cursor=gnext",
    );

    const failed = screen
      .getByRole("heading", { name: "Failed fan-out jobs (read-only)" })
      .closest("section") as HTMLElement;
    expect(within(failed).getByText("db_busy")).toBeInTheDocument();
    expect(within(failed).getByText("Failed at")).toBeInTheDocument();
    expect(within(failed).getAllByText("Target count")[0]!.nextElementSibling).toHaveTextContent("100");
    expect(within(failed).getAllByText("Delivered count")[0]!.nextElementSibling).toHaveTextContent("40");
    expect(within(failed).getByText("Membership version")).toBeInTheDocument();
    expect(within(failed).getByText("Explicit audience")).toBeInTheDocument();
    expect(within(failed).queryByText("Last error")).toBeInTheDocument();
    const explicitCard = within(failed)
      .getByText("Explicit audience")
      .closest("dl")!
      .closest("li")!;
    expect(within(explicitCard).queryByText("Group")).not.toBeInTheDocument();
    expect(within(failed).getAllByText("Message metadata retained; sender outbox owns retry.").length).toBe(2);
    expect(within(failed).queryByRole("button")).not.toBeInTheDocument();
    expect(within(failed).queryByTestId("retry-button")).not.toBeInTheDocument();
    expect(within(failed).getByRole("link", { name: "View group" })).toHaveAttribute(
      "href",
      `/messages/conversations/${GROUP_ID}`,
    );
    expect(screen.getByRole("link", { name: /More failed jobs/ })).toHaveAttribute(
      "href",
      "/admin/messages/groups?fanoutCursor=fnext",
    );
    expect(container.innerHTML).not.toContain("authSub");
    expect(container.innerHTML).not.toContain("session-token");
  });

  it("preserves the other cursor on pagination and renders Start over for cursor pages", async () => {
    mockListGroups.mockResolvedValueOnce({ groups: [group()], nextCursor: "g2" });
    mockListFanout.mockResolvedValueOnce({ jobs: [fanoutJob()], nextCursor: "f2" });
    render(await renderPage({ cursor: "g1", fanoutCursor: "f1" }));
    expect(mockListGroups).toHaveBeenCalledWith("session-token", {
      scope: "all",
      limit: 50,
      includeDeleted: true,
      cursor: "g1",
    });
    expect(mockListFanout).toHaveBeenCalledWith({
      limit: 20,
      state: "failed",
      cursor: "f1",
    });
    expect(screen.getByRole("link", { name: "More groups" })).toHaveAttribute(
      "href",
      "/admin/messages/groups?cursor=g2&fanoutCursor=f1",
    );
    expect(screen.getByRole("link", { name: "More failed jobs" })).toHaveAttribute(
      "href",
      "/admin/messages/groups?cursor=g1&fanoutCursor=f2",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/admin/messages/groups",
    );
  });

  it("rejects malformed cursors before calling the service", async () => {
    render(await renderPage({ cursor: ["a", "b"], fanoutCursor: "" }));
    expect(screen.getByText("This page link is invalid.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/admin/messages/groups",
    );
    expect(mockListGroups).not.toHaveBeenCalled();
    expect(mockListFanout).not.toHaveBeenCalled();
  });

  it("isolates group and fanout errors and maps invalid cursors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockListGroups.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    mockListFanout.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    render(await renderPage());
    expect(
      screen.getByText("This page link is invalid.", { selector: ".message-error" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The message service is unavailable. Try again shortly."),
    ).toBeInTheDocument();
    warn.mockRestore();
  });
});
