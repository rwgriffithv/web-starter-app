import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn(), isAdmin: vi.fn() }));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, getUser: vi.fn(), searchUsers: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getModerationDirectory: vi.fn(),
    getModerationLexicon: vi.fn(),
    getModerationUser: vi.fn(),
    listModerationEvents: vi.fn(),
    logMessageFailure: vi.fn(),
  };
});
vi.mock("@/app/admin/users/user-forms", () => ({
  MessageModerationControls: (props: {
    sub: string;
    activeBan: { bannedUntil: number } | null;
    unacknowledgedWarnings: number;
    totalWarnings: number;
    isSelf: boolean;
  }) => (
    <div data-testid="user-moderation-controls">
      {props.sub}|{props.activeBan ? props.activeBan.bannedUntil : "none"}|
      {props.unacknowledgedWarnings}|{props.totalWarnings}|{String(props.isSelf)}
    </div>
  ),
}));
vi.mock("./moderation-form", () => ({
  ModerationBlockWordsForm: (props: { revision: number; terms: string }) => (
    <div data-testid="block-words-form">
      {props.revision}:{props.terms}
    </div>
  ),
  RevokeModerationWarningForm: (props: { sub: string; warningId: string }) => (
    <div data-testid="revoke-warning-form">
      {props.sub}:{props.warningId}
    </div>
  ),
}));

import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  AuthServiceError,
  getUser as getAuthUser,
  searchUsers,
  type IdentityUser,
} from "@/lib/auth-client";
import {
  MessageServiceError,
  getModerationDirectory,
  getModerationLexicon,
  getModerationUser,
  listModerationEvents,
  logMessageFailure,
  type ModerationDirectoryPage,
} from "@/lib/message-client";
import {
  AUTH_UNAVAILABLE_MESSAGE,
  INVALID_PAGE_LINK_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  NOT_FOUND_MESSAGE,
} from "@/app/messages/error-message";
import AdminMessageModerationPage from "./page";

const mockIsAdmin = vi.mocked(isAdmin);
const mockGetCurrentUser = vi.mocked(getCurrentUser);
const mockGetLexicon = vi.mocked(getModerationLexicon);
const mockGetUser = vi.mocked(getModerationUser);
const mockDirectory = vi.mocked(getModerationDirectory);
const mockSearchUsers = vi.mocked(searchUsers);
const mockAuthGetUser = vi.mocked(getAuthUser);
const mockListEvents = vi.mocked(listModerationEvents);
const mockLog = vi.mocked(logMessageFailure);

const lexicon = {
  revision: 3,
  updatedAt: 1_700_000_000,
  terms: ["badword", "rude"],
};

const events = {
  events: [
    {
      seq: 2,
      kind: "ban_issued" as const,
      authSub: "target-sub",
      actor: "admin:admin-sub",
      detail: "durationSeconds=3600",
      createdAt: 1_700_000_000,
    },
    {
      seq: 1,
      kind: "lexicon_replaced" as const,
      actor: "admin:admin-sub",
      detail: "revision=3 terms=2",
      createdAt: 1_699_999_000,
    },
  ],
  nextCursor: "next-cursor",
};

const userDetail = {
  authSub: "target-sub",
  activeBan: {
    bannedUntil: 1_700_086_400,
    reason: "Repeated spam",
    issuedBy: "admin:admin-sub",
    issuedAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
  },
  warningSummary: { active: 1, acknowledged: 1, revoked: 1, total: 3 },
  warnings: [
    {
      id: "active-1",
      reason: "Active warning",
      issuedBy: "admin:admin-sub",
      createdAt: 1_700_000_000,
    },
    {
      id: "ack-1",
      reason: "Acknowledged warning",
      issuedBy: "admin:admin-sub",
      createdAt: 1_699_990_000,
      acknowledgedAt: 1_699_995_000,
    },
    {
      id: "rev-1",
      reason: "Revoked warning",
      issuedBy: "admin:admin-sub",
      createdAt: 1_699_980_000,
      revokedAt: 1_699_985_000,
      revokedBy: "admin:admin-sub",
    },
  ],
};

const directoryUser = {
  authSub: "target-sub",
  activeBan: {
    bannedUntil: 1_700_086_400,
    reason: "Repeated spam",
    issuedBy: "admin:admin-sub",
    issuedAt: 1_700_000_000,
    updatedAt: 1_700_000_000,
  },
  unacknowledgedWarnings: 1,
  totalWarnings: 2,
  lastWarningAt: 1_700_000_000,
  lastBannedAt: 1_699_900_000,
};

function makeIdentity(overrides: Partial<IdentityUser>): IdentityUser {
  return {
    sub: "target-sub",
    username: "target",
    name: "Target User",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

function emptyDirectory(): ModerationDirectoryPage {
  return { users: [], total: 0, limit: 20, offset: 0 };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockGetCurrentUser.mockResolvedValue({
    sub: "admin-sub",
    username: "admin",
    bannedUntil: null,
    banReason: null,
    name: "Admin",
    role: "admin",
    createdAt: "2026-01-01T00:00:00Z",
  });
  mockGetLexicon.mockResolvedValue(lexicon);
  mockListEvents.mockResolvedValue(events);
  mockGetUser.mockResolvedValue(userDetail);
  mockDirectory.mockResolvedValue(emptyDirectory());
  mockSearchUsers.mockResolvedValue({ items: [], total: 0, limit: 100, truncated: false });
  mockAuthGetUser.mockResolvedValue(makeIdentity({}));
});

describe("AdminMessageModerationPage", () => {
  it("denies non-admin access without calling the services", async () => {
    mockIsAdmin.mockResolvedValue(false);
    render(await AdminMessageModerationPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Unauthorized.")).toBeInTheDocument();
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
    expect(mockGetLexicon).not.toHaveBeenCalled();
    expect(mockDirectory).not.toHaveBeenCalled();
    expect(mockSearchUsers).not.toHaveBeenCalled();
    expect(mockListEvents).not.toHaveBeenCalled();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("renders block words, directory, detail, and audit events with preserved params", async () => {
    mockSearchUsers.mockResolvedValue({
      items: [
        makeIdentity({ sub: "target-sub", username: "target", name: "Target User" }),
      ],
      total: 150,
      limit: 100,
      truncated: true,
    });
    mockDirectory.mockResolvedValue({
      users: [directoryUser],
      total: 45,
      limit: 20,
      offset: 20,
    });
    const { container } = render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({
          q: " alice ",
          banStatus: "active",
          warningStatus: "active",
          minWarnings: "1",
          sort: "total_warnings",
          dir: "asc",
          page: "2",
          user: "target-sub",
          cursor: "cursor-1",
        }),
      }),
    );
    expect(mockGetLexicon).toHaveBeenCalledTimes(1);
    expect(mockSearchUsers).toHaveBeenCalledWith("alice", {
      limit: 100,
      timeoutMs: 3_000,
    });
    expect(mockDirectory).toHaveBeenCalledWith({
      authSubs: ["target-sub"],
      limit: 20,
      offset: 20,
      banStatus: "active",
      warningStatus: "active",
      minWarnings: 1,
      sort: "total_warnings",
      direction: "asc",
    });
    expect(mockListEvents).toHaveBeenCalledWith({ limit: 20, cursor: "cursor-1" });
    expect(mockGetUser).toHaveBeenCalledWith("target-sub");
    expect(mockAuthGetUser).not.toHaveBeenCalled();

    expect(screen.getByRole("heading", { name: "Blocked words" })).toBeInTheDocument();
    expect(
      screen.getByText(/Revision 3 · updated 2023-11-14 22:13 UTC · 2 blocked words/),
    ).toBeInTheDocument();
    expect(screen.getByTestId("block-words-form").textContent).toBe("3:badword\nrude");

    expect(
      screen.getByRole("heading", { name: "Moderation user directory" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Search users")).toHaveValue("alice");
    expect(screen.getByLabelText("Messaging ban")).toHaveValue("active");
    expect(screen.getByLabelText("Warning state")).toHaveValue("active");
    expect(screen.getByLabelText("Minimum total warnings")).toHaveValue(1);
    expect(screen.getByLabelText("Sort by")).toHaveValue("total_warnings");
    expect(screen.getByLabelText("Direction")).toHaveValue("asc");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your search matched more than 100 accounts.",
    );
    const directoryRow = screen.getByText("target").closest("tr") as HTMLElement;
    expect(within(directoryRow).getByText("Target User")).toBeInTheDocument();
    expect(within(directoryRow).getByText("2")).toBeInTheDocument();
    expect(within(directoryRow).getByText("1")).toBeInTheDocument();
    expect(within(directoryRow).getByText("2023-11-14 22:13 UTC")).toBeInTheDocument();
    expect(within(directoryRow).getByText("2023-11-13 18:26 UTC")).toBeInTheDocument();
    expect(within(directoryRow).getByText(/Until 2023-11-15 22:13 UTC/)).toBeInTheDocument();
    expect(within(directoryRow).getByText("Issued by admin:admin-sub")).toBeInTheDocument();
    expect(within(directoryRow).getByText("Reason: Repeated spam")).toBeInTheDocument();
    const detailLink = within(directoryRow).getByRole("link", { name: "View / manage" });
    const detailHref = detailLink.getAttribute("href") ?? "";
    expect(detailHref).toContain("/admin/messages/moderation?");
    const detailParams = new URLSearchParams(detailHref.split("?")[1]);
    expect(Object.fromEntries(detailParams)).toEqual({
      q: "alice",
      banStatus: "active",
      warningStatus: "active",
      minWarnings: "1",
      sort: "total_warnings",
      dir: "asc",
      page: "2",
      user: "target-sub",
    });
    const nextDirectory = screen.getByRole("link", { name: "Next" });
    const nextParams = new URLSearchParams((nextDirectory.getAttribute("href") ?? "").split("?")[1]);
    expect(nextParams.get("page")).toBe("3");
    expect(nextParams.get("q")).toBe("alice");
    expect(nextParams.get("sort")).toBe("total_warnings");
    const previousDirectory = screen.getByRole("link", { name: "Previous" });
    const previousParams = new URLSearchParams(
      (previousDirectory.getAttribute("href") ?? "").split("?")[1],
    );
    expect(previousParams.get("page")).toBeNull();
    expect(previousParams.get("q")).toBe("alice");

    expect(screen.getByRole("heading", { name: "User moderation detail" })).toBeInTheDocument();
    expect(screen.getByLabelText("User auth sub")).toHaveValue("target-sub");
    const preserved = Array.from(
      container.querySelectorAll('input[type="hidden"]'),
    ).map((input) => [input.getAttribute("name"), (input as HTMLInputElement).value]);
    expect(preserved).toEqual(
      expect.arrayContaining([
        ["q", "alice"],
        ["banStatus", "active"],
        ["warningStatus", "active"],
        ["minWarnings", "1"],
        ["sort", "total_warnings"],
        ["dir", "asc"],
        ["page", "2"],
      ]),
    );
    expect(
      screen.getByText(
        /Messaging banned until 2023-11-15 22:13 UTC \(issued by admin:admin-sub\)\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 active, 1 acknowledged, 1 revoked, 3 total/)).toBeInTheDocument();
    expect(screen.getByTestId("user-moderation-controls")).toHaveTextContent(
      "target-sub|1700086400|1|3|false",
    );

    const activeRow = screen.getByText("Active warning").closest("tr") as HTMLElement;
    expect(within(activeRow).getByText("Active")).toBeInTheDocument();
    expect(within(activeRow).getByText("admin:admin-sub")).toBeInTheDocument();
    expect(within(activeRow).getByTestId("revoke-warning-form")).toHaveTextContent(
      "target-sub:active-1",
    );
    const acknowledgedRow = screen
      .getByText("Acknowledged warning")
      .closest("tr") as HTMLElement;
    expect(within(acknowledgedRow).getByText(/Acknowledged 2023-11-14/)).toBeInTheDocument();
    expect(within(acknowledgedRow).queryByTestId("revoke-warning-form")).not.toBeInTheDocument();
    const revokedRow = screen.getByText("Revoked warning").closest("tr") as HTMLElement;
    expect(within(revokedRow).getByText(/Revoked 2023-11-14/)).toBeInTheDocument();
    expect(within(revokedRow).queryByTestId("revoke-warning-form")).not.toBeInTheDocument();
    expect(screen.queryByText("Sensitive word")).not.toBeInTheDocument();
    expect(screen.queryByText("badword")).not.toBeInTheDocument();

    expect(
      screen.getByRole("heading", { name: "Recent moderation audit events" }),
    ).toBeInTheDocument();
    const eventRow = screen.getByText("ban_issued").closest("tr") as HTMLElement;
    expect(within(eventRow).getByText("2")).toBeInTheDocument();
    expect(within(eventRow).getByText("admin:admin-sub")).toBeInTheDocument();
    expect(within(eventRow).getByText("target-sub")).toBeInTheDocument();
    expect(within(eventRow).getByText("durationSeconds=3600")).toBeInTheDocument();
    const nextEvents = screen.getByRole("link", { name: "Next events" });
    const nextEventParams = new URLSearchParams(
      (nextEvents.getAttribute("href") ?? "").split("?")[1],
    );
    expect(Object.fromEntries(nextEventParams)).toEqual({
      q: "alice",
      banStatus: "active",
      warningStatus: "active",
      minWarnings: "1",
      sort: "total_warnings",
      dir: "asc",
      page: "2",
      cursor: "next-cursor",
      user: "target-sub",
    });
    const startOver = screen.getByRole("link", { name: "Start over" });
    const startOverParams = new URLSearchParams(
      (startOver.getAttribute("href") ?? "").split("?")[1],
    );
    expect(startOverParams.get("cursor")).toBeNull();
    expect(startOverParams.get("q")).toBe("alice");
    expect(startOverParams.get("user")).toBe("target-sub");
  });

  it("normalizes repeated and invalid directory params to defaults", async () => {
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({
          q: ["a", "b"],
          banStatus: ["active", "none"],
          warningStatus: "unknown",
          minWarnings: "-1",
          sort: "invalid",
          dir: "up",
          page: "0",
        }),
      }),
    );
    expect(mockSearchUsers).not.toHaveBeenCalled();
    expect(mockDirectory).toHaveBeenCalledWith({
      limit: 20,
      offset: 0,
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
    });
    expect(screen.getByText("No moderated users match these filters.")).toBeInTheDocument();
  });

  it("renders metadata fallbacks when no-search identity hydration is missing or fails", async () => {
    mockDirectory.mockResolvedValue({
      users: [
        { ...directoryUser, authSub: "sub-resolved" },
        { ...directoryUser, authSub: "sub-missing" },
        { ...directoryUser, authSub: "sub-unavailable" },
      ],
      total: 3,
      limit: 20,
      offset: 0,
    });
    mockAuthGetUser.mockImplementation(async (sub) => {
      if (sub === "sub-resolved") {
        return makeIdentity({ sub, username: "resolved-user", name: "Resolved User" });
      }
      if (sub === "sub-missing") throw new AuthServiceError(404, "not_found");
      throw new AuthServiceError(503, "auth service unavailable");
    });
    render(await AdminMessageModerationPage({ searchParams: Promise.resolve({}) }));
    const resolvedRow = screen.getByText("resolved-user").closest("tr") as HTMLElement;
    expect(within(resolvedRow).getByText("Resolved User")).toBeInTheDocument();
    const missingRow = screen.getByText("sub-missing").closest("tr") as HTMLElement;
    expect(within(missingRow).getByText("Former user")).toBeInTheDocument();
    const unavailableRow = screen.getByText("sub-unavailable").closest("tr") as HTMLElement;
    expect(within(unavailableRow).getByText("App user")).toBeInTheDocument();
    expect(mockAuthGetUser).toHaveBeenCalledWith("sub-resolved", { timeoutMs: 3_000 });
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation directory identity hydration",
      expect.objectContaining({ source: "auth" }),
    );
  });

  it("fails closed when auth user search fails", async () => {
    mockSearchUsers.mockRejectedValue(new AuthServiceError(503, "auth service unavailable"));
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({ q: "target" }),
      }),
    );
    expect(mockDirectory).not.toHaveBeenCalled();
    expect(screen.getByText(AUTH_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation directory search",
      expect.objectContaining({ source: "auth" }),
    );
    expect(screen.getByRole("heading", { name: "Blocked words" })).toBeInTheDocument();
  });

  it("marks self-detail controls as self", async () => {
    mockGetCurrentUser.mockResolvedValue({
      sub: "target-sub",
      username: "target",
      bannedUntil: null,
      banReason: null,
      name: "Target",
      role: "admin",
      createdAt: "2026-01-01T00:00:00Z",
    });
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({ user: "target-sub" }),
      }),
    );
    expect(screen.getByTestId("user-moderation-controls")).toHaveTextContent(
      "target-sub|1700086400|1|3|true",
    );
  });

  it("isolates lexicon, directory, user, and event read failures", async () => {
    mockGetLexicon.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    mockDirectory.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    mockGetUser.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    mockListEvents.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_cursor" }),
    );
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({ user: "missing-sub" }),
      }),
    );
    expect(screen.getAllByText(MESSAGE_UNAVAILABLE_MESSAGE)).toHaveLength(2);
    expect(screen.getByText(NOT_FOUND_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(INVALID_PAGE_LINK_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId("block-words-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-moderation-controls")).not.toBeInTheDocument();
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation lexicon",
      expect.any(MessageServiceError),
    );
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation directory",
      expect.any(MessageServiceError),
    );
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation user detail",
      expect.any(MessageServiceError),
    );
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation events",
      expect.any(MessageServiceError),
    );
  });

  it("rejects malformed cursor params before calling the service and shows empty events", async () => {
    mockListEvents.mockResolvedValue({ events: [] });
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({ cursor: ["a", "b"] }),
      }),
    );
    expect(mockListEvents).not.toHaveBeenCalled();
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(screen.getByText(INVALID_PAGE_LINK_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Blocked words" })).toBeInTheDocument();
  });

  it("shows the empty directory and event states when configured with no data", async () => {
    mockDirectory.mockResolvedValue(emptyDirectory());
    mockListEvents.mockResolvedValue({ events: [] });
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({}),
      }),
    );
    expect(screen.getByText("No moderated users match these filters.")).toBeInTheDocument();
    expect(screen.getByText("No moderation events recorded yet.")).toBeInTheDocument();
    expect(screen.getByLabelText("User auth sub")).toHaveValue("");
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(mockAuthGetUser).not.toHaveBeenCalled();
  });
});
