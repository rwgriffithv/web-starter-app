import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "__Host-app_session" }));
vi.mock("@/lib/auth-client", () => ({ getCurrentSession: vi.fn() }));
vi.mock("@/lib/db", () => ({ getUserRole: vi.fn() }));

import { cookies } from "next/headers";
import { getCurrentSession } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";
import { GET } from "./route";

const mockCookies = vi.mocked(cookies);
const mockGetCurrentSession = vi.mocked(getCurrentSession);
const mockGetUserRole = vi.mocked(getUserRole);

const user = {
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

function setCookieToken(token: string | undefined): void {
  mockCookies.mockResolvedValue({
    get: (name: string) =>
      name === "__Host-app_session" && token ? { name, value: token } : undefined,
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/auth/session", () => {
  it("reports unauthenticated without a cookie and never calls the auth service", async () => {
    setCookieToken(undefined);
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: false });
    expect(mockGetCurrentSession).not.toHaveBeenCalled();
  });

  it("reports an active admin session via the current-session lookup + app role", async () => {
    setCookieToken("session-token");
    mockGetCurrentSession.mockResolvedValue({ session, user });
    mockGetUserRole.mockReturnValue("admin");
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: true, username: "admin", isAdmin: true });
    expect(mockGetCurrentSession).toHaveBeenCalledWith("session-token");
  });

  it("reports a guest session as authenticated non-admin", async () => {
    setCookieToken("session-token");
    mockGetCurrentSession.mockResolvedValue({
      session,
      user: { ...user, sub: "sub-2", username: "alice" },
    });
    mockGetUserRole.mockReturnValue("guest");
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: true, username: "alice", isAdmin: false });
  });

  it("reports an expired or revoked session and service failures as unauthenticated", async () => {
    setCookieToken("session-token");
    mockGetCurrentSession.mockRejectedValue(new Error("invalid_session"));
    expect(await (await GET()).json()).toEqual({ authenticated: false });
  });
});
