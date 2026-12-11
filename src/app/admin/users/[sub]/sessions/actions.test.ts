import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  return {
    AuthServiceError,
    revokeUserSession: vi.fn(),
    revokeUserSessions: vi.fn(),
  };
});

import { isAdmin } from "@/lib/auth";
import {
  AuthServiceError,
  revokeUserSession,
  revokeUserSessions,
} from "@/lib/auth-client";
import { revokeAllUserSessionsAction, revokeUserSessionAction } from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockRevokeOne = vi.mocked(revokeUserSession);
const mockRevokeAll = vi.mocked(revokeUserSessions);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
});

describe("admin user session actions", () => {
  it("reject non-admins", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await revokeUserSessionAction(null, formData({ sub: "s1", sessionId: "sess-1" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(await revokeAllUserSessionsAction(null, formData({ sub: "s1" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockRevokeOne).not.toHaveBeenCalled();
    expect(mockRevokeAll).not.toHaveBeenCalled();
  });

  it("revokes one session through the management API", async () => {
    mockRevokeOne.mockResolvedValue({ success: true });
    expect(await revokeUserSessionAction(null, formData({ sub: "s1", sessionId: "sess-1" }))).toEqual({
      success: true,
    });
    expect(mockRevokeOne).toHaveBeenCalledWith("s1", "sess-1");
  });

  it("revokes every session for the user", async () => {
    mockRevokeAll.mockResolvedValue({ success: true });
    expect(await revokeAllUserSessionsAction(null, formData({ sub: "s1" }))).toEqual({
      success: true,
    });
    expect(mockRevokeAll).toHaveBeenCalledWith("s1");
  });

  it("maps a missing session to a friendly message", async () => {
    mockRevokeOne.mockRejectedValue(new AuthServiceError(404, "session_not_found"));
    expect(await revokeUserSessionAction(null, formData({ sub: "s1", sessionId: "sess-1" }))).toEqual({
      success: false,
      error: "Session not found.",
    });
  });

  it("maps a missing user to a friendly message", async () => {
    mockRevokeAll.mockRejectedValue(new AuthServiceError(404, "user_not_found"));
    expect(await revokeAllUserSessionsAction(null, formData({ sub: "s1" }))).toEqual({
      success: false,
      error: "User not found.",
    });
  });

  it("requires the target fields", async () => {
    expect(await revokeUserSessionAction(null, formData({ sub: "s1" }))).toEqual({
      success: false,
      error: "Missing session.",
    });
    expect(await revokeAllUserSessionsAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing user.",
    });
  });
});
