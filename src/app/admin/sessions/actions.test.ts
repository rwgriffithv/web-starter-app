import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "__Host-app_session", isAdmin: vi.fn() }));
vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  return { AuthServiceError, revokeSession: vi.fn(), revokeOtherSessions: vi.fn() };
});

import { cookies } from "next/headers";
import { isAdmin } from "@/lib/auth";
import {
  AuthServiceError,
  revokeOtherSessions,
  revokeSession,
} from "@/lib/auth-client";
import { revokeOtherSessionsAction, revokeSessionAction } from "./actions";

const mockCookies = vi.mocked(cookies);
const mockIsAdmin = vi.mocked(isAdmin);
const mockRevokeSession = vi.mocked(revokeSession);
const mockRevokeOthers = vi.mocked(revokeOtherSessions);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockCookies.mockResolvedValue({
    get: (name: string) =>
      name === "__Host-app_session" ? { name, value: "session-token" } : undefined,
  } as unknown as Awaited<ReturnType<typeof cookies>>);
});

describe("revokeSessionAction", () => {
  it("rejects non-admins", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await revokeSessionAction(null, formData({ sessionId: "sess-1" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockRevokeSession).not.toHaveBeenCalled();
  });

  it("requires a session id", async () => {
    expect(await revokeSessionAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing session.",
    });
  });

  it("revokes with the opaque session token from the cookie", async () => {
    mockRevokeSession.mockResolvedValue({ success: true });
    expect(await revokeSessionAction(null, formData({ sessionId: "sess-1" }))).toEqual({
      success: true,
    });
    expect(mockRevokeSession).toHaveBeenCalledWith("session-token", "sess-1");
  });

  it("maps a missing session to a friendly message", async () => {
    mockRevokeSession.mockRejectedValue(new AuthServiceError(404, "session_not_found"));
    expect(await revokeSessionAction(null, formData({ sessionId: "sess-1" }))).toEqual({
      success: false,
      error: "Session not found.",
    });
  });

  it("reports a missing cookie without calling the auth service", async () => {
    mockCookies.mockResolvedValue({
      get: () => undefined,
    } as unknown as Awaited<ReturnType<typeof cookies>>);
    expect(await revokeSessionAction(null, formData({ sessionId: "sess-1" }))).toEqual({
      success: false,
      error: "Your session has expired. Sign in again.",
    });
    expect(mockRevokeSession).not.toHaveBeenCalled();
  });
});

describe("revokeOtherSessionsAction", () => {
  it("rejects non-admins", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await revokeOtherSessionsAction(null)).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockRevokeOthers).not.toHaveBeenCalled();
  });

  it("revokes every other session with the current token", async () => {
    mockRevokeOthers.mockResolvedValue({ success: true });
    expect(await revokeOtherSessionsAction(null)).toEqual({ success: true });
    expect(mockRevokeOthers).toHaveBeenCalledWith("session-token");
  });

  it("reports a service failure without leaking internals", async () => {
    mockRevokeOthers.mockRejectedValue(new Error("connect ECONNREFUSED"));
    expect(await revokeOtherSessionsAction(null)).toEqual({
      success: false,
      error: "Failed to revoke the other sessions.",
    });
  });
});
