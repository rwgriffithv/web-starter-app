import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ ACCESS_COOKIE: "session", isAdmin: vi.fn() }));
vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  return { AuthServiceError, revokeSession: vi.fn() };
});

import { cookies } from "next/headers";
import { isAdmin } from "@/lib/auth";
import { AuthServiceError, revokeSession } from "@/lib/auth-client";
import { revokeSessionAction } from "./actions";

const mockCookies = vi.mocked(cookies);
const mockIsAdmin = vi.mocked(isAdmin);
const mockRevokeSession = vi.mocked(revokeSession);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockCookies.mockResolvedValue({
    get: (name: string) => (name === "session" ? { value: "access-token" } : undefined),
  } as unknown as Awaited<ReturnType<typeof cookies>>);
});

describe("revokeSessionAction", () => {
  it("rejects non-admins", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await revokeSessionAction(null, formData({ familyId: "fam-1" }))).toEqual({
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

  it("revokes with the access token from the cookie", async () => {
    mockRevokeSession.mockResolvedValue({ success: true });
    expect(await revokeSessionAction(null, formData({ familyId: "fam-1" }))).toEqual({
      success: true,
    });
    expect(mockRevokeSession).toHaveBeenCalledWith("access-token", "fam-1");
  });

  it("maps a missing session to a friendly message", async () => {
    mockRevokeSession.mockRejectedValue(new AuthServiceError(404, "session_not_found"));
    expect(await revokeSessionAction(null, formData({ familyId: "fam-1" }))).toEqual({
      success: false,
      error: "Session not found.",
    });
  });
});
