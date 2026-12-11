import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({
  getIdentity: vi.fn(),
  logout: vi.fn(),
  refreshTokens: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ getUserRole: vi.fn() }));

import { cookies, headers } from "next/headers";
import { getIdentity, logout, refreshTokens } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";
import { destroySession, forwardedClientIp, getCurrentUser, isAdmin, refreshSession, setSessionCookies } from "./auth";

const mockCookies = vi.mocked(cookies);
const mockHeaders = vi.mocked(headers);
const mockGetIdentity = vi.mocked(getIdentity);
const mockLogout = vi.mocked(logout);
const mockRefreshTokens = vi.mocked(refreshTokens);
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
    expect(mockGetIdentity).not.toHaveBeenCalled();
  });

  it("maps the auth identity plus the app-owned role", async () => {
    jar.set("session", "access-token");
    mockGetIdentity.mockResolvedValue(identity);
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
    expect(mockGetIdentity).toHaveBeenCalledWith("access-token");
    expect(mockGetUserRole).toHaveBeenCalledWith("sub-1");
  });

  it("returns null when the auth service rejects the token", async () => {
    jar.set("session", "revoked-token");
    mockGetIdentity.mockRejectedValue(new Error("invalid_access_token"));
    expect(await getCurrentUser()).toBeNull();
    expect(await isAdmin()).toBe(false);
  });
});

describe("session cookies", () => {
  it("setSessionCookies writes httpOnly access and refresh cookies", async () => {
    const now = Math.floor(Date.now() / 1000);
    await setSessionCookies({
      accessToken: "a",
      accessExpiresAt: now + 3600,
      refreshToken: "r",
      refreshExpiresAt: now + 86400,
      user: identity,
    });
    expect(setSpy).toHaveBeenCalledWith("session", "a", expect.objectContaining({ httpOnly: true, maxAge: expect.any(Number) }));
    expect(setSpy).toHaveBeenCalledWith("refresh_token", "r", expect.objectContaining({ httpOnly: true }));
  });

  it("refreshSession forwards the client IP and rewrites both cookies", async () => {
    jar.set("refresh_token", "refresh-1");
    setRequestHeaders({ "cf-connecting-ip": "203.0.113.7" });
    const now = Math.floor(Date.now() / 1000);
    mockRefreshTokens.mockResolvedValue({
      accessToken: "a2",
      accessExpiresAt: now + 3600,
      refreshToken: "r2",
      refreshExpiresAt: now + 86400,
      user: identity,
    });
    expect(await refreshSession()).toBe(true);
    expect(mockRefreshTokens).toHaveBeenCalledWith("refresh-1", "203.0.113.7");
    expect(setSpy).toHaveBeenCalledWith("session", "a2", expect.objectContaining({ httpOnly: true }));
    expect(setSpy).toHaveBeenCalledWith("refresh_token", "r2", expect.objectContaining({ httpOnly: true }));
  });

  it("destroySession revokes the refresh token and clears both cookies", async () => {
    jar.set("refresh_token", "refresh-1");
    mockLogout.mockResolvedValue({ success: true });
    await destroySession();
    expect(mockLogout).toHaveBeenCalledWith("refresh-1");
    expect(setSpy).toHaveBeenCalledWith("session", "", expect.objectContaining({ maxAge: 0 }));
    expect(setSpy).toHaveBeenCalledWith("refresh_token", "", expect.objectContaining({ maxAge: 0 }));
    expect(mockRefreshTokens).not.toHaveBeenCalled();
  });
});
