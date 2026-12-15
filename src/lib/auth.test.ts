import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/auth-client", () => {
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
    getCurrentSession: vi.fn(),
    logout: vi.fn(),
  };
});
vi.mock("@/lib/db", () => ({ getUserRole: vi.fn() }));

import { cookies, headers } from "next/headers";
import { AuthServiceError, getCurrentSession, logout } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";
import {
  SESSION_COOKIE,
  destroySession,
  forwardedClientIp,
  getCurrentUser,
  getSessionToken,
  isAdmin,
  setSessionCookie,
} from "./auth";

const mockCookies = vi.mocked(cookies);
const mockHeaders = vi.mocked(headers);
const mockGetCurrentSession = vi.mocked(getCurrentSession);
const mockLogout = vi.mocked(logout);
const mockGetUserRole = vi.mocked(getUserRole);

let jar: Map<string, string>;
let setSpy: ReturnType<typeof vi.fn>;

const identity = {
  sub: "sub-1",
  username: "admin",
  name: "Admin",
  isActive: true,
  bannedUntil: null,
  banReason: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};

const session = {
  id: "sess-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  idleExpiresAt: 1893456000,
  absoluteExpiresAt: 1893459600,
  clientId: "app",
  userAgent: null,
  clientIp: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  jar = new Map();
  setSpy = vi.fn((name: string, value: string) => {
    jar.set(name, value);
  });
  const store = {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: setSpy,
  };
  mockCookies.mockResolvedValue(store as never);
});

function setRequestHeaders(values: Record<string, string>): void {
  mockHeaders.mockResolvedValue({
    get: (name: string) => values[name] ?? null,
  } as never);
}

describe("forwardedClientIp", () => {
  it("uses a validated CF-Connecting-IP and never X-Forwarded-For", async () => {
    setRequestHeaders({ "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.1" });
    expect(await forwardedClientIp()).toBe("203.0.113.7");

    setRequestHeaders({ "x-forwarded-for": "198.51.100.1" });
    expect(await forwardedClientIp()).toBeUndefined();

    setRequestHeaders({ "cf-connecting-ip": "not-an-ip" });
    expect(await forwardedClientIp()).toBeUndefined();
  });
});

describe("getCurrentUser", () => {
  it("returns null without a session cookie and never calls the auth service", async () => {
    expect(await getCurrentUser()).toBeNull();
    expect(mockGetCurrentSession).not.toHaveBeenCalled();
  });

  it("maps the auth identity plus the app-owned role", async () => {
    jar.set(SESSION_COOKIE, "session-token");
    mockGetCurrentSession.mockResolvedValue({ session, user: identity });
    mockGetUserRole.mockReturnValue("admin");

    expect(await getCurrentUser()).toEqual({
      sub: "sub-1",
      username: "admin",
      name: "Admin",
      bannedUntil: null,
      banReason: null,
      role: "admin",
      createdAt: identity.createdAt,
    });
    expect(mockGetCurrentSession).toHaveBeenCalledWith("session-token");
    expect(mockGetUserRole).toHaveBeenCalledWith("sub-1");
  });

  it("returns null when the auth service rejects the session", async () => {
    jar.set(SESSION_COOKIE, "revoked-session");
    mockGetCurrentSession.mockRejectedValue(new AuthServiceError(401, "invalid_session"));
    expect(await getCurrentUser()).toBeNull();
    expect(await isAdmin()).toBe(false);
  });
});

describe("getSessionToken", () => {
  it("returns the HttpOnly cookie value for server-side capability requests", async () => {
    jar.set(SESSION_COOKIE, "session-token");
    await expect(getSessionToken()).resolves.toBe("session-token");
    expect(mockGetCurrentSession).not.toHaveBeenCalled();
  });

  it("returns null when there is no session", async () => {
    await expect(getSessionToken()).resolves.toBeNull();
  });
});

describe("session cookies", () => {
  it("writes the single opaque session cookie with the Host prefix rules", async () => {
    const now = Math.floor(Date.now() / 1000);
    await setSessionCookie("session-token", now + 3600);

    expect(setSpy).toHaveBeenCalledWith(
      SESSION_COOKIE,
      "session-token",
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: expect.any(Number),
      }),
    );
    const [, , options] = setSpy.mock.calls[0] as [string, string, { maxAge: number }];
    expect(options.maxAge).toBeGreaterThan(3500);
    expect(options.maxAge).toBeLessThanOrEqual(3600);
  });

  it("never writes a negative maxAge for an already-expired session", async () => {
    await setSessionCookie("session-token", 1);
    const [, , options] = setSpy.mock.calls[0] as [string, string, { maxAge: number }];
    expect(options.maxAge).toBe(0);
  });

  it("destroySession revokes the current session and clears the cookie", async () => {
    jar.set(SESSION_COOKIE, "session-token");
    mockLogout.mockResolvedValue({ success: true });
    await destroySession();
    expect(mockLogout).toHaveBeenCalledWith("session-token");
    expect(setSpy).toHaveBeenCalledWith(
      SESSION_COOKIE,
      "",
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 }),
    );
  });

  it("clears the cookie even when the auth service is unavailable", async () => {
    jar.set(SESSION_COOKIE, "session-token");
    mockLogout.mockRejectedValue(new Error("auth down"));
    await expect(destroySession()).resolves.toBeUndefined();
    expect(setSpy).toHaveBeenCalledWith(SESSION_COOKIE, "", expect.objectContaining({ maxAge: 0 }));
  });

  it("clears the cookie without calling the auth service when no session is present", async () => {
    await destroySession();
    expect(mockLogout).not.toHaveBeenCalled();
    expect(setSpy).toHaveBeenCalledWith(SESSION_COOKIE, "", expect.objectContaining({ maxAge: 0 }));
  });
});
