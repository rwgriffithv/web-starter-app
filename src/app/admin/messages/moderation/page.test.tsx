import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn(), isAdmin: vi.fn() }));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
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
  ModerationLexiconForm: (props: { revision: number; termsJson: string }) => (
    <div data-testid="lexicon-form">
      {props.revision}:{props.termsJson}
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
  MessageServiceError,
  getModerationLexicon,
  getModerationUser,
  listModerationEvents,
  logMessageFailure,
} from "@/lib/message-client";
import {
  INVALID_PAGE_LINK_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  NOT_FOUND_MESSAGE,
} from "@/app/messages/error-message";
import AdminMessageModerationPage from "./page";

const mockIsAdmin = vi.mocked(isAdmin);
const mockGetCurrentUser = vi.mocked(getCurrentUser);
const mockGetLexicon = vi.mocked(getModerationLexicon);
const mockGetUser = vi.mocked(getModerationUser);
const mockListEvents = vi.mocked(listModerationEvents);
const mockLog = vi.mocked(logMessageFailure);

const lexicon = {
  revision: 3,
  updatedAt: 1_700_000_000,
  terms: [
    { term: "badword", action: "block" as const },
    { term: "rude", action: "warn" as const },
  ],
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
      source: "admin" as const,
      issuedBy: "admin:admin-sub",
      createdAt: 1_700_000_000,
    },
    {
      id: "ack-1",
      reason: "Acknowledged warning",
      source: "admin" as const,
      issuedBy: "admin:admin-sub",
      createdAt: 1_699_990_000,
      acknowledgedAt: 1_699_995_000,
    },
    {
      id: "rev-1",
      reason: "Revoked warning",
      source: "sensitive_word" as const,
      matchedTerm: "badword",
      messageId: "11111111-1111-4111-8111-111111111111",
      issuedBy: "system:sensitive_words",
      createdAt: 1_699_980_000,
      revokedAt: 1_699_985_000,
      revokedBy: "admin:admin-sub",
    },
  ],
};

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
});

describe("AdminMessageModerationPage", () => {
  it("denies non-admin access without calling the message service", async () => {
    mockIsAdmin.mockResolvedValue(false);
    render(await AdminMessageModerationPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Unauthorized.")).toBeInTheDocument();
    expect(mockGetCurrentUser).not.toHaveBeenCalled();
    expect(mockGetLexicon).not.toHaveBeenCalled();
    expect(mockListEvents).not.toHaveBeenCalled();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("renders the lexicon editor, user detail, warning controls, and audit events", async () => {
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({ user: "target-sub", cursor: "cursor-1" }),
      }),
    );
    expect(mockGetLexicon).toHaveBeenCalledTimes(1);
    expect(mockListEvents).toHaveBeenCalledWith({ limit: 20, cursor: "cursor-1" });
    expect(mockGetUser).toHaveBeenCalledWith("target-sub");

    expect(screen.getByRole("heading", { name: "Sensitive-word lexicon" })).toBeInTheDocument();
    expect(
      screen.getByText(/Revision 3 · updated 2023-11-14 22:13 UTC · 2 terms/),
    ).toBeInTheDocument();
    const lexiconForm = screen.getByTestId("lexicon-form");
    expect(lexiconForm.textContent).toContain('3:[\n  {\n    "term": "badword"');
    expect(lexiconForm.textContent).toContain('"action": "warn"');

    expect(screen.getByRole("heading", { name: "User moderation detail" })).toBeInTheDocument();
    expect(screen.getByLabelText("User auth sub")).toHaveValue("target-sub");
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
    expect(within(activeRow).getByTestId("revoke-warning-form")).toHaveTextContent(
      "target-sub:active-1",
    );
    const acknowledgedRow = screen
      .getByText("Acknowledged warning")
      .closest("tr") as HTMLElement;
    expect(within(acknowledgedRow).getByText(/Acknowledged 2023-11-14/)).toBeInTheDocument();
    expect(within(acknowledgedRow).queryByTestId("revoke-warning-form")).not.toBeInTheDocument();
    const revokedRow = screen.getByText("Revoked warning").closest("tr") as HTMLElement;
    expect(within(revokedRow).getByText("Sensitive word")).toBeInTheDocument();
    expect(within(revokedRow).getByText("badword")).toBeInTheDocument();
    expect(within(revokedRow).getByText(/Revoked 2023-11-14/)).toBeInTheDocument();
    expect(within(revokedRow).queryByTestId("revoke-warning-form")).not.toBeInTheDocument();

    expect(
      screen.getByRole("heading", { name: "Recent moderation audit events" }),
    ).toBeInTheDocument();
    const eventRow = screen.getByText("ban_issued").closest("tr") as HTMLElement;
    expect(within(eventRow).getByText("2")).toBeInTheDocument();
    expect(within(eventRow).getByText("admin:admin-sub")).toBeInTheDocument();
    expect(within(eventRow).getByText("target-sub")).toBeInTheDocument();
    expect(within(eventRow).getByText("durationSeconds=3600")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next events" })).toHaveAttribute(
      "href",
      "/admin/messages/moderation?cursor=next-cursor&user=target-sub",
    );
    expect(screen.getByRole("link", { name: "Start over" })).toHaveAttribute(
      "href",
      "/admin/messages/moderation?user=target-sub",
    );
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

  it("isolates lexicon, user, and event read failures", async () => {
    mockGetLexicon.mockRejectedValue(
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
    expect(screen.getByText(MESSAGE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(NOT_FOUND_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(INVALID_PAGE_LINK_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId("lexicon-form")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-moderation-controls")).not.toBeInTheDocument();
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation lexicon",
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
    expect(screen.getByRole("heading", { name: "Sensitive-word lexicon" })).toBeInTheDocument();
  });

  it("shows the empty event state when configured with no events", async () => {
    mockListEvents.mockResolvedValue({ events: [] });
    render(
      await AdminMessageModerationPage({
        searchParams: Promise.resolve({}),
      }),
    );
    expect(screen.getByText("No moderation events recorded yet.")).toBeInTheDocument();
    expect(screen.getByLabelText("User auth sub")).toHaveValue("");
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});
