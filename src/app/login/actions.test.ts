import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  destroySession: vi.fn(),
  forwardedClientIp: vi.fn().mockResolvedValue("203.0.113.7"),
  setSessionCookie: vi.fn(),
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
  return {
    login: vi.fn(),
    configuredClientId: vi.fn(() => "app"),
    AuthServiceError,
    BannedLoginError,
  };
});

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { AuthServiceError, BannedLoginError, login as authLogin } from "@/lib/auth-client";
import { destroySession, setSessionCookie } from "@/lib/auth";
import { getUserRole } from "@/lib/db";
import { login, logout } from "./actions";

const mockAuthLogin = vi.mocked(authLogin);
const mockSetSessionCookie = vi.mocked(setSessionCookie);
const mockDestroySession = vi.mocked(destroySession);
const mockGetUserRole = vi.mocked(getUserRole);
const mockRedirect = vi.mocked(redirect);
const mockRevalidatePath = vi.mocked(revalidatePath);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

const result = {
  sessionToken: "session-token",
  session: {
    id: "sess-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    idleExpiresAt: 9999999999,
    absoluteExpiresAt: 9999999999,
    clientId: "app",
    userAgent: null,
    clientIp: null,
  },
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
    expect(mockSetSessionCookie).not.toHaveBeenCalled();
  });

  it("explains an unregistered first-party client", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(401, "invalid_client"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Sign-in is not configured for this app. Contact an administrator.",
    });
  });

  it("maps a 429 to a rate-limit message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(429, "rate_limited"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Too many sign-in attempts. Please try again shortly.",
    });
  });

  it("maps a 400 password_too_long to a clear message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(400, "password_too_long"));
    expect(await login(null, formData({ username: "admin", password: "a".repeat(1025) }))).toEqual({
      error: "That password is too long. Please enter a shorter password.",
    });
    expect(mockSetSessionCookie).not.toHaveBeenCalled();
  });

  it("maps a 503 password_busy to a retry message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(503, "password_busy"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Sign-in is busy right now. Please try again shortly.",
    });
    expect(mockSetSessionCookie).not.toHaveBeenCalled();
  });

  it("keeps other 400 and 503 failures on the generic fallback", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(400, "invalid_request"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Sign-in is unavailable right now. Please try again later.",
    });
    mockAuthLogin.mockRejectedValue(new AuthServiceError(503, "service_unavailable"));
    expect(await login(null, formData({ username: "admin", password: "password123" }))).toEqual({
      error: "Sign-in is unavailable right now. Please try again later.",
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

  it("maps a disabled account to a disabled message", async () => {
    mockAuthLogin.mockRejectedValue(new AuthServiceError(403, "account_disabled"));
    expect(await login(null, formData({ username: "laura", password: "password123" }))).toEqual({
      error: "This account is disabled.",
    });
  });

  it("sets one session cookie and sends admins to the dashboard", async () => {
    mockAuthLogin.mockResolvedValue(result);
    mockGetUserRole.mockReturnValue("admin");
    await login(null, formData({ username: "admin", password: "password123" }));
    expect(mockAuthLogin).toHaveBeenCalledWith(
      "admin",
      "password123",
      "app",
      "203.0.113.7",
    );
    expect(mockSetSessionCookie).toHaveBeenCalledWith(
      "session-token",
      result.session.absoluteExpiresAt,
    );
    expect(mockRevalidatePath).toHaveBeenCalledWith("/", "layout");
    expect(mockDestroySession).not.toHaveBeenCalled();
    expect(mockRedirect).toHaveBeenCalledWith("/admin");
  });

  it("sends non-admins back to the site", async () => {
    mockAuthLogin.mockResolvedValue(result);
    mockGetUserRole.mockReturnValue("guest");
    await login(null, formData({ username: "guest", password: "password123" }));
    expect(mockSetSessionCookie).toHaveBeenCalledWith(
      "session-token",
      result.session.absoluteExpiresAt,
    );
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });
});

describe("logout action", () => {
  it("revokes the current session and returns to the site", async () => {
    mockDestroySession.mockResolvedValue();
    await logout();
    expect(mockDestroySession).toHaveBeenCalled();
    expect(mockRevalidatePath).toHaveBeenCalledWith("/", "layout");
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });
});
