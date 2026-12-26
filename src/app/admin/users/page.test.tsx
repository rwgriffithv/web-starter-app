import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, getAuthConfig: vi.fn(), listUsers: vi.fn() };
});
vi.mock("@/lib/db", () => ({
  getUserRoles: vi.fn(),
  getVerifiedIdentities: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getModerationSummaries: vi.fn(),
    isMessageConfigured: vi.fn(),
    logMessageFailure: vi.fn(),
  };
});
vi.mock("./actions", () => ({
  banUserAction: vi.fn(),
  banUserFromMessagingAction: vi.fn(),
  createUserAction: vi.fn(),
  createVerificationLinkAction: vi.fn(),
  deleteUserAction: vi.fn(),
  purgeUserAction: vi.fn(),
  unbanUserAction: vi.fn(),
  unbanUserFromMessagingAction: vi.fn(),
  warnUserFromMessagingAction: vi.fn(),
}));

import { getCurrentUser } from "@/lib/auth";
import { getAuthConfig, listUsers, type IdentityUser } from "@/lib/auth-client";
import { getUserRoles, getVerifiedIdentities } from "@/lib/db";
import {
  MessageServiceError,
  getModerationSummaries,
  isMessageConfigured,
  logMessageFailure,
} from "@/lib/message-client";
import { MESSAGE_UNAVAILABLE_MESSAGE } from "@/app/messages/error-message";
import AdminUsersPage from "./page";

const mockUser = vi.mocked(getCurrentUser);
const mockListUsers = vi.mocked(listUsers);
const mockAuthConfig = vi.mocked(getAuthConfig);
const mockRoles = vi.mocked(getUserRoles);
const mockVerified = vi.mocked(getVerifiedIdentities);
const mockConfigured = vi.mocked(isMessageConfigured);
const mockSummaries = vi.mocked(getModerationSummaries);
const mockLogMessageFailure = vi.mocked(logMessageFailure);

function identity(overrides: Partial<IdentityUser>): IdentityUser {
  return {
    sub: "sub",
    username: "user",
    name: "User",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue({
    sub: "admin-sub",
    username: "admin",
    name: "Admin",
    bannedUntil: null,
    banReason: null,
    role: "admin",
    createdAt: "2026-01-01T00:00:00Z",
  });
  mockListUsers.mockResolvedValue({
    items: [
      identity({ sub: "admin-sub", username: "admin", name: "Admin" }),
      identity({ sub: "target-sub", username: "target", name: "Target User" }),
    ],
    total: 2,
    limit: 20,
    offset: 0,
  });
  mockAuthConfig.mockResolvedValue({
    passwordMinLength: 8,
    sessionIdleTtlSeconds: 1,
    sessionAbsoluteTtlSeconds: 1,
    accessTtlSeconds: 1,
    tokenTtlSeconds: 1,
    issuer: "https://auth.test",
    jwksUrl: "https://auth.test/jwks.json",
  });
  mockRoles.mockReturnValue({ "admin-sub": "admin", "target-sub": "guest" });
  mockVerified.mockReturnValue({ "target-sub": "2026-01-02T00:00:00Z" });
  mockConfigured.mockReturnValue(true);
  mockSummaries.mockResolvedValue({
    users: [
      {
        authSub: "admin-sub",
        activeBan: null,
        unacknowledgedWarnings: 1,
        totalWarnings: 1,
      },
      {
        authSub: "target-sub",
        activeBan: {
          bannedUntil: 1_700_086_400,
          reason: "Repeated spam",
          issuedBy: "admin:admin-sub",
          issuedAt: 1_700_000_000,
          updatedAt: 1_700_000_000,
        },
        unacknowledgedWarnings: 2,
        totalWarnings: 3,
      },
    ],
  });
});

describe("AdminUsersPage messaging moderation", () => {
  it("renders moderation summaries and separate messaging controls per row", async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({ page: "1" }) }));
    expect(mockSummaries).toHaveBeenCalledWith(["admin-sub", "target-sub"]);

    const targetRow = screen.getByText("target").closest("tr") as HTMLElement;
    expect(within(targetRow).getByText("Messaging restricted")).toBeInTheDocument();
    expect(within(targetRow).getByText("2 unacknowledged warnings")).toBeInTheDocument();
    expect(
      within(targetRow).getByText("Messaging banned until 2023-11-15 22:13 UTC"),
    ).toBeInTheDocument();
    expect(within(targetRow).getByText("2 unacknowledged / 3 warnings")).toBeInTheDocument();
    expect(within(targetRow).getByRole("button", { name: "Warn" })).toBeEnabled();
    expect(within(targetRow).getByRole("button", { name: "Unban messaging" })).toBeEnabled();
    // Account-ban controls remain separate and present alongside messaging controls.
    expect(within(targetRow).getByRole("button", { name: "Ban" })).toBeEnabled();

    const selfRow = screen
      .getByText("admin", { selector: "td[data-label='Username']" })
      .closest("tr") as HTMLElement;
    expect(within(selfRow).getByText("1 unacknowledged warning")).toBeInTheDocument();
    expect(within(selfRow).getByRole("button", { name: "Warn" })).toBeDisabled();
    expect(within(selfRow).getByRole("button", { name: "Ban from messaging" })).toBeDisabled();
    expect(
      within(selfRow).getByText(
        "You cannot ban your own account from messaging. Another admin must do it if needed.",
      ),
    ).toBeInTheDocument();
  });

  it("isolates summary failures and still renders user rows with controls", async () => {
    const error = new MessageServiceError({ source: "message", status: 503, code: "unavailable" });
    mockSummaries.mockRejectedValue(error);
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }));
    expect(mockLogMessageFailure).toHaveBeenCalledWith("admin moderation summaries", error);
    expect(screen.getByText(MESSAGE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    const targetRow = screen.getByText("target").closest("tr") as HTMLElement;
    expect(within(targetRow).getByText("No active messaging ban")).toBeInTheDocument();
    expect(within(targetRow).queryByText("Messaging restricted")).not.toBeInTheDocument();
    expect(within(targetRow).getByRole("button", { name: "Ban from messaging" })).toBeEnabled();
  });

  it("omits messaging controls and summary calls when messages are not configured", async () => {
    mockConfigured.mockReturnValue(false);
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }));
    expect(mockSummaries).not.toHaveBeenCalled();
    expect(screen.queryByText("Messaging moderation (web app remains available)")).not.toBeInTheDocument();
    expect(screen.getByText("target")).toBeInTheDocument();
  });
});
