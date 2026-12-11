import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthServiceError,
  BannedLoginError,
  banUser,
  checkHealth,
  createUser,
  deleteUser,
  findDeletedUserByUsername,
  getAuthConfig,
  getAuthSettings,
  getIdentity,
  getStats,
  getUser,
  introspect,
  issueAccountToken,
  listSessions,
  login,
  purgeUser,
  resetUserPassword,
  revokeSession,
  revokeUserTokens,
  setUserActive,
  unbanUser,
} from "./auth-client";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_SERVICE_URL = "http://auth.test:8082";
  process.env.AUTH_API_TOKEN = "service-token";
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AUTH_SERVICE_URL;
  delete process.env.AUTH_API_TOKEN;
});

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

const identity = {
  sub: "s1",
  username: "alice",
  name: "Alice",
  isActive: true,
  createdAt: "",
  updatedAt: "",
  bannedUntil: null,
  banReason: null,
  deletedAt: null,
};

const fullStats = {
  uptimeSeconds: 42,
  counters: { requests: 1, logins: 2, loginFailures: 3, refreshes: 4, rateLimited: 5 },
  users: { total: 10, active: 9 },
  refreshTokens: { total: 8, active: 7 },
  settings: { password_min_length: 12 },
};

const tokenPair = {
  accessToken: "a",
  accessExpiresAt: 1,
  refreshToken: "r",
  refreshExpiresAt: 2,
  user: identity,
};

describe("auth-client", () => {
  it("checks auth health without a service token", async () => {
    fetchMock.mockResolvedValue(okJson({ status: "ok" }));
    await expect(checkHealth()).resolves.toEqual({ status: "ok" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/healthz");
    expect(init.headers).not.toHaveProperty("authorization");
  });

  it("bounds requests and maps an abort to auth unavailable", async () => {
    fetchMock.mockResolvedValue(okJson({ status: "ok" }));
    await checkHealth();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"));
    const error = await checkHealth().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthServiceError);
    expect((error as AuthServiceError).status).toBe(0);
    expect((error as AuthServiceError).message).toBe("auth service unavailable");
  });

  it("bounds optional auth reads to 3 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock
      .mockResolvedValueOnce(
        okJson({
          passwordMinLength: 8,
          accessTtlSeconds: 1,
          refreshTtlSeconds: 2,
          tokenTtlSeconds: 3,
        }),
      )
      .mockResolvedValueOnce(okJson({ settings: {}, definitions: [] }));

    await getAuthConfig();
    await getAuthSettings();

    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([3_000, 3_000]);
    timeout.mockRestore();
  });

  it("maps a response-body read failure to an auth error", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new DOMException("The operation was aborted.", "AbortError");
      },
      text: async () => "",
    });
    const error = await checkHealth().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthServiceError);
    expect((error as AuthServiceError).status).toBe(0);
    expect((error as AuthServiceError).message).toBe("auth service unavailable");
  });

  it("maps invalid JSON to an invalid-response auth error", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
      text: async () => "",
    });
    const error = await checkHealth().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuthServiceError);
    expect((error as AuthServiceError).status).toBe(0);
    expect((error as AuthServiceError).message).toBe("invalid auth service response");
  });

  it("login forwards the client IP for rate limiting when given", async () => {
    fetchMock.mockResolvedValue(okJson(tokenPair));
    await login("alice", "password123", "203.0.113.7");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/login");
    expect(init.headers).toMatchObject({ "x-client-ip": "203.0.113.7" });
    expect(JSON.parse(String(init.body))).toEqual({ identifier: "alice", password: "password123" });
  });

  it("login omits the client-IP header when none is given", async () => {
    fetchMock.mockResolvedValue(okJson(tokenPair));
    await login("alice", "password123");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("x-client-ip");
  });

  it("createUser and deleteUser use the service token", async () => {
    fetchMock.mockResolvedValue(okJson(identity));
    await createUser({ username: "bob", name: "Bob", password: "password123" });
    const [createUrl, createInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(createUrl).toBe("http://auth.test:8082/auth/api/v1/users");
    expect(createInit.method).toBe("POST");
    expect(createInit.headers).toMatchObject({ authorization: "Bearer service-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await deleteUser("s1");
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(deleteUrl).toBe("http://auth.test:8082/auth/api/v1/users/s1");
    expect(deleteInit.method).toBe("DELETE");
    expect(deleteInit.headers).toMatchObject({ authorization: "Bearer service-token" });
  });

  it("encodes every management path segment", async () => {
    const sub = "a/b?c#d";
    const encoded = "a%2Fb%3Fc%23d";
    fetchMock
      .mockResolvedValueOnce(okJson(identity))
      .mockResolvedValueOnce(okJson({ success: true }))
      .mockResolvedValueOnce(okJson({ success: true, purged: true }))
      .mockResolvedValueOnce(okJson({ success: true, changed: true }))
      .mockResolvedValueOnce(okJson(identity))
      .mockResolvedValueOnce(okJson(identity))
      .mockResolvedValueOnce(okJson({ token: "t", expiresAt: 1, purpose: "verify" }));

    await getUser(sub);
    await deleteUser(sub);
    await purgeUser(sub);
    await resetUserPassword(sub, "password123");
    await banUser(sub, { durationSeconds: 60 });
    await unbanUser(sub);
    await issueAccountToken(sub, "verify");

    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls).toEqual([
      `http://auth.test:8082/auth/api/v1/users/${encoded}`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}?purge=true`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}/password`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}/ban`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}/unban`,
      `http://auth.test:8082/auth/api/v1/users/${encoded}/tokens`,
    ]);
  });

  it("banUser and unbanUser call the management ban endpoints with the service token", async () => {
    fetchMock.mockResolvedValue(okJson({ ...identity, bannedUntil: 1893456000 }));
    await banUser("s1", { durationSeconds: 3600, reason: "spam" });
    const [banUrl, banInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(banUrl).toBe("http://auth.test:8082/auth/api/v1/users/s1/ban");
    expect(banInit.method).toBe("POST");
    expect(banInit.headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(JSON.parse(String(banInit.body))).toEqual({ durationSeconds: 3600, reason: "spam" });

    fetchMock.mockResolvedValue(okJson(identity));
    await unbanUser("s1");
    const [unbanUrl, unbanInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(unbanUrl).toBe("http://auth.test:8082/auth/api/v1/users/s1/unban");
    expect(unbanInit.method).toBe("POST");
  });

  it("rejects a response whose shape does not match the contract", async () => {
    fetchMock.mockResolvedValue(okJson({ accessToken: "only-a-token" }));
    await expect(login("alice", "password123")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("rejects an identity payload without deletedAt", async () => {
    const withoutDeletedAt: Record<string, unknown> = { ...identity };
    delete withoutDeletedAt.deletedAt;
    fetchMock.mockResolvedValue(okJson(withoutDeletedAt));
    await expect(getUser("s1")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("uses the management API for tombstone lookup, activation, and token revocation", async () => {
    fetchMock.mockResolvedValue(okJson({ items: [], total: 0, limit: 1, offset: 0 }));
    await findDeletedUserByUsername("admin");
    const [deletedUrl, deletedInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(deletedUrl).toBe(
      "http://auth.test:8082/auth/api/v1/users?deleted=true&username=admin&limit=1",
    );
    expect(deletedInit.headers).toMatchObject({ authorization: "Bearer service-token" });

    fetchMock.mockResolvedValue(okJson(identity));
    await setUserActive("s1", true);
    const [activeUrl, activeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(activeUrl).toBe("http://auth.test:8082/auth/api/v1/users/s1");
    expect(activeInit.method).toBe("PATCH");
    expect(JSON.parse(String(activeInit.body))).toEqual({ isActive: true });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await revokeUserTokens("s1");
    const [revokeUrl, revokeInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(revokeUrl).toBe("http://auth.test:8082/auth/api/v1/users/s1/revoke-tokens");
    expect(revokeInit.method).toBe("POST");
    expect(revokeInit.headers).toMatchObject({ authorization: "Bearer service-token" });
  });

  it("lists and revokes sessions with the user access token", async () => {
    const session = {
      familyId: "fam-1",
      jti: "jti-1",
      createdAt: "2026-12-07T00:00:00Z",
      expiresAt: 1893456000,
      tokenVersion: 1,
    };
    fetchMock.mockResolvedValue(okJson({ items: [session] }));
    const list = await listSessions("access-token");
    expect(list.items).toEqual([session]);
    const [listUrl, listInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(listUrl).toBe("http://auth.test:8082/auth/api/v1/sessions");
    expect(listInit.headers).toMatchObject({ authorization: "Bearer access-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await revokeSession("access-token", "fam-1");
    const [revokeUrl, revokeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(revokeUrl).toBe("http://auth.test:8082/auth/api/v1/sessions/fam-1");
    expect(revokeInit.method).toBe("DELETE");
    expect(revokeInit.headers).toMatchObject({ authorization: "Bearer access-token" });
  });

  it("rejects a malformed session list", async () => {
    fetchMock.mockResolvedValue(okJson({ items: [{ familyId: "fam-1" }] }));
    await expect(listSessions("access-token")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("maps service error bodies to AuthServiceError with status", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({ error: "username_taken" }),
      json: async () => ({ error: "username_taken" }),
    });
    await expect(
      createUser({ username: "bob", name: "Bob", password: "password123" }),
    ).rejects.toMatchObject({ name: "AuthServiceError", status: 409, message: "username_taken" });
    await expect(login("bob", "password123")).rejects.toBeInstanceOf(AuthServiceError);
  });

  it("maps network failures to a status-0 AuthServiceError", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    await expect(login("bob", "password123")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "auth service unavailable",
    });
  });

  it("validates the full stats envelope", async () => {
    fetchMock.mockResolvedValue(okJson(fullStats));
    await expect(getStats()).resolves.toEqual(fullStats);

    const withoutCounters = { ...fullStats, counters: undefined };
    fetchMock.mockResolvedValue(okJson(withoutCounters));
    await expect(getStats()).rejects.toMatchObject({
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("validates the introspection expiry when present", async () => {
    fetchMock.mockResolvedValue(
      okJson({ active: true, sub: "s1", username: "alice", name: "", expiresAt: 123 }),
    );
    await expect(introspect("access-token")).resolves.toMatchObject({
      name: "",
      expiresAt: 123,
    });

    fetchMock.mockResolvedValue(okJson({ active: true, expiresAt: "soon" }));
    await expect(introspect("access-token")).rejects.toMatchObject({ status: 0 });
  });

  it("returns the purge branch metadata", async () => {
    fetchMock.mockResolvedValue(okJson({ success: true, purged: true }));
    await expect(purgeUser("s1")).resolves.toEqual({ success: true, purged: true });
  });

  it("validates the me envelope before unwrapping the user", async () => {
    fetchMock.mockResolvedValue(okJson({ user: identity, expiresAt: 123 }));
    await expect(getIdentity("access-token")).resolves.toEqual(identity);

    fetchMock.mockResolvedValue(okJson({ user: identity }));
    await expect(getIdentity("access-token")).rejects.toMatchObject({ status: 0 });
  });

  it("surfaces bannedUntil on a banned login", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ error: "account_banned", bannedUntil: 1893456000 }),
      json: async () => ({ error: "account_banned", bannedUntil: 1893456000 }),
    });
    const error = await login("alice", "password123").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BannedLoginError);
    expect((error as BannedLoginError).bannedUntil).toBe(1893456000);
  });

  it("leaves bannedUntil null when the ban body omits it", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ error: "account_banned" }),
      json: async () => ({ error: "account_banned" }),
    });
    const error = await login("alice", "password123").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BannedLoginError);
    expect((error as BannedLoginError).bannedUntil).toBeNull();
  });
});
