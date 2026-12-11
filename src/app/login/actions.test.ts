import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  destroySession: vi.fn(),
  forwardedClientIp: vi.fn().mockResolvedValue("203.0.113.7"),
  setSessionCookies: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getUserRole: vi.fn() }));
vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  class BannedLoginError extends AuthServiceError {
    readonly bannedUntil: number | null;
    constructor(status: number, message: string, bannedUntil: number | null) {
      super(status, message);
      this.name = "BannedLoginError";
      this.bannedUntil = bannedUntil;
    }
  }
  return { login: vi.fn(), AuthServiceError, BannedLoginError };
});

import { redirect } from "next/navigation";
import { AuthServiceError, BannedLoginError, login as authLogin } from "@/lib/auth-client";
import { setSessionCookies } from "@/lib/auth";
import { getUserRole } from "@/lib/db";
import { login } from "./actions";

const mockAuthLogin = vi.mocked(authLogin);
const mockSetSessionCookies = vi.mocked(setSessionCookies);
const mockGetUserRole = vi.mocked(getUserRole);
const mockRedirect = vi.mocked(redirect);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const pair = {
  accessToken: "access",
  accessExpiresAt: 9999999999,
  refreshToken: "refresh",
  refreshExpiresAt: 9999999999,
  user: {
    sub: "sub-1",
    username: "admin",
    name: "Admin",
    isActive: true,
    createdAt: "",
    updatedAt: "",
    bannedUntil: null,
    banReason: null,
    deletedAt: null,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("login action", () => {
  it("rejects missing fields before calling the auth service", async () => {
    expect(await login(null, formData({ username: "admin" }))).toEqual({
      error: "Invalid username or password.",
    });
    expect(await login(null, formData({ password: "secret" }))).toEqual({
      error: "Invalid username or password.",
    });
    expect(mockAuthLogin).not.toHaveBeenCalled();
  });

  it("maps a 401 from the auth service to the generic login error", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(401, "invalid_credentials"));
    expect(await login(null, formData({ username: "admin", password: "wrong" }))).toEqual({
      error: "Invalid username or password.",
    });
    expect(mockSetSessionCookies).not.toHaveBeenCalled();
  });

  it("maps a 429 to a rate-limit message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(429, "rate_limited"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Too many sign-in attempts. Please try again shortly.",
    });
  });

  it("maps an account_banned 403 to a banned message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(403, "account_banned"));
    expect(await login(null, formData({ username: "laura", password: "password123" }))).toEqual({
      error: "This account is banned. Please contact an administrator.",
    });
  });

  it("includes the ban expiry when the error carries one", async () => {
    mockAuthLogin.mockRejectedValue(new BannedLoginError(403, "account_banned", 1893456000));
    expect(await login(null, formData({ username: "laura", password: "password123" }))).toEqual({
      error: "This account is banned until 2030-01-01. Please contact an administrator.",
    });
  });

  it("sets both cookies and sends admins to the dashboard", async () => {
    mockAuthLogin.mockResolvedValue(pair);
    mockGetUserRole.mockReturnValue("admin");
    await login(null, formData({ username: "admin", password: "password123" }));
    expect(mockAuthLogin).toHaveBeenCalledWith("admin", "password123", "203.0.113.7");
    expect(mockSetSessionCookies).toHaveBeenCalledWith(pair);
    expect(mockRedirect).toHaveBeenCalledWith("/admin");
  });

  it("sends non-admins back to the site", async () => {
    mockAuthLogin.mockResolvedValue(pair);
    mockGetUserRole.mockReturnValue("guest");
    await login(null, formData({ username: "guest", password: "password123" }));
    expect(mockSetSessionCookies).toHaveBeenCalledWith(pair);
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });
});
