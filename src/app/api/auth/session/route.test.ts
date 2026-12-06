import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("@/lib/auth", () => ({ ACCESS_COOKIE: "session" }));
vi.mock("@/lib/auth-client", () => ({ introspect: vi.fn() }));
vi.mock("@/lib/db", () => ({ getUserRole: vi.fn() }));

import { cookies } from "next/headers";
import { introspect } from "@/lib/auth-client";
import { getUserRole } from "@/lib/db";
import { GET } from "./route";

const mockCookies = vi.mocked(cookies);
const mockIntrospect = vi.mocked(introspect);
const mockGetUserRole = vi.mocked(getUserRole);

function setCookieToken(token: string | undefined): void {
  mockCookies.mockResolvedValue({
    get: (name: string) => (name === "session" && token ? { name, value: token } : undefined),
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/auth/session", () => {
  it("reports unauthenticated without a cookie and never calls introspect", async () => {
    setCookieToken(undefined);
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: false });
    expect(mockIntrospect).not.toHaveBeenCalled();
  });

  it("reports an active admin session via introspection + app role", async () => {
    setCookieToken("access-1");
    mockIntrospect.mockResolvedValue({ active: true, sub: "sub-1", username: "admin" });
    mockGetUserRole.mockReturnValue("admin");
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: true, username: "admin", isAdmin: true });
  });

  it("reports a guest session as authenticated non-admin", async () => {
    setCookieToken("access-1");
    mockIntrospect.mockResolvedValue({ active: true, sub: "sub-2", username: "alice" });
    mockGetUserRole.mockReturnValue("guest");
    const response = await GET();
    expect(await response.json()).toEqual({ authenticated: true, username: "alice", isAdmin: false });
  });

  it("reports revoked tokens and service failures as unauthenticated", async () => {
    setCookieToken("access-1");
    mockIntrospect.mockResolvedValue({ active: false });
    expect(await (await GET()).json()).toEqual({ authenticated: false });

    mockIntrospect.mockRejectedValue(new Error("auth down"));
    expect(await (await GET()).json()).toEqual({ authenticated: false });
  });
});
