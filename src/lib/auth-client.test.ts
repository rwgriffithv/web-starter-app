import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthServiceError,
  BannedLoginError,
  addCapabilityPurposeMinters,
  banUser,
  checkHealth,
  configuredClientId,
  confirmAccountToken,
  createUser,
  deleteUser,
  findDeletedUserByUsername,
  findUserByUsername,
  getAuthConfig,
  getAuthSettings,
  getCapabilityPurpose,
  getCurrentSession,
  getStats,
  getUser,
  issueAccountToken,
  listSessions,
  listUserSessions,
  listUsers,
  login,
  logout,
  mintAccessToken,
  mintCapability,
  purgeUser,
  resetUserPassword,
  revokeOtherSessions,
  revokeSession,
  revokeUserSession,
  revokeUserSessions,
  searchUsers,
  setUserActive,
  unbanUser,
  updateOwnProfile,
  upsertCapabilityPurpose,
  upsertClient,
} from "./auth-client";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_SERVICE_URL = "http://auth.test:8082";
  process.env.AUTH_API_TOKEN = "service-token";
  delete process.env.AUTH_CLIENT_ID;
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AUTH_SERVICE_URL;
  delete process.env.AUTH_API_TOKEN;
  delete process.env.AUTH_CLIENT_ID;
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

const sessionInfo = {
  id: "sess-1",
  createdAt: "2026-12-07T00:00:00Z",
  lastSeenAt: "2026-12-07T00:05:00Z",
  idleExpiresAt: 1893456000,
  absoluteExpiresAt: 1893459600,
  clientId: "app",
  userAgent: null,
  clientIp: null,
};

const sessionSummary = {
  ...sessionInfo,
  revokedAt: null,
  revokeReason: null,
  current: true,
};

const loginResult = {
  sessionToken: "session-token",
  session: sessionInfo,
  user: identity,
};

const fullStats = {
  uptimeSeconds: 42,
  counters: {
    requests: 1,
    logins: 2,
    loginFailures: 3,
    sessionLookups: 4,
    accessTokens: 5,
    capabilities: 6,
    rateLimited: 7,
  },
  users: { total: 10, active: 9 },
  sessions: { total: 4, active: 3 },
  clients: { total: 2, active: 2 },
  purposes: { total: 1, active: 1 },
  settings: { password_min_length: 12 },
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
          sessionIdleTtlSeconds: 3600,
          sessionAbsoluteTtlSeconds: 86400,
          accessTtlSeconds: 1,
          tokenTtlSeconds: 3,
          issuer: "https://auth.test",
          jwksUrl: "https://auth.test/.well-known/jwks.json",
        }),
      )
      .mockResolvedValueOnce(okJson({ settings: {}, definitions: [] }));

    await getAuthConfig();
    await getAuthSettings();

    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([3_000, 3_000]);
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe("http://auth.test:8082/config");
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

  it("login sends the client id and forwards the client IP for rate limiting", async () => {
    fetchMock.mockResolvedValue(okJson(loginResult));
    await login("alice", "password123", "app", "203.0.113.7");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/sessions");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "x-client-ip": "203.0.113.7" });
    expect(JSON.parse(String(init.body))).toEqual({
      identifier: "alice",
      password: "password123",
      clientId: "app",
    });
  });

  it("login defaults to the configured client id and omits the client-IP header", async () => {
    fetchMock.mockResolvedValue(okJson(loginResult));
    await login("alice", "password123");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("x-client-ip");
    expect(JSON.parse(String(init.body))).toEqual({
      identifier: "alice",
      password: "password123",
      clientId: "app",
    });
  });

  it("reads AUTH_CLIENT_ID for the default client id", () => {
    expect(configuredClientId()).toBe("app");
    process.env.AUTH_CLIENT_ID = "  my-app  ";
    expect(configuredClientId()).toBe("my-app");
    process.env.AUTH_CLIENT_ID = "   ";
    expect(configuredClientId()).toBe("app");
  });

  it("createUser and deleteUser use the service token on admin paths", async () => {
    fetchMock.mockResolvedValue(okJson(identity));
    await createUser({ username: "bob", name: "Bob", password: "password123" });
    const [createUrl, createInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(createUrl).toBe("http://auth.test:8082/auth/api/v1/admin/users");
    expect(createInit.method).toBe("POST");
    expect(createInit.headers).toMatchObject({ authorization: "Bearer service-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await deleteUser("s1");
    const [deleteUrl, deleteInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(deleteUrl).toBe("http://auth.test:8082/auth/api/v1/admin/users/s1");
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
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}?purge=true`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}/password`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}/ban`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}/unban`,
      `http://auth.test:8082/auth/api/v1/admin/users/${encoded}/account-tokens`,
    ]);
  });

  it("banUser and unbanUser call the management ban endpoints with the service token", async () => {
    fetchMock.mockResolvedValue(okJson({ ...identity, bannedUntil: 1893456000 }));
    await banUser("s1", { durationSeconds: 3600, reason: "spam" });
    const [banUrl, banInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(banUrl).toBe("http://auth.test:8082/auth/api/v1/admin/users/s1/ban");
    expect(banInit.method).toBe("POST");
    expect(banInit.headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(JSON.parse(String(banInit.body))).toEqual({ durationSeconds: 3600, reason: "spam" });

    fetchMock.mockResolvedValue(okJson(identity));
    await unbanUser("s1");
    const [unbanUrl, unbanInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(unbanUrl).toBe("http://auth.test:8082/auth/api/v1/admin/users/s1/unban");
    expect(unbanInit.method).toBe("POST");
  });

  it("rejects a response whose shape does not match the login contract", async () => {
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

  it("uses the management API for tombstone lookup and activation", async () => {
    fetchMock.mockResolvedValue(okJson({ items: [], total: 0, limit: 1, offset: 0 }));
    await findDeletedUserByUsername("admin");
    const [deletedUrl, deletedInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(deletedUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/users?deleted=true&username=admin&limit=1",
    );
    expect(deletedInit.headers).toMatchObject({ authorization: "Bearer service-token" });

    fetchMock.mockResolvedValue(okJson(identity));
    await setUserActive("s1", true);
    const [activeUrl, activeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(activeUrl).toBe("http://auth.test:8082/auth/api/v1/admin/users/s1");
    expect(activeInit.method).toBe("PATCH");
    expect(JSON.parse(String(activeInit.body))).toEqual({ isActive: true });
  });

  it("lists and revokes another user's sessions through the admin API", async () => {
    fetchMock
      .mockResolvedValueOnce(okJson({ items: [sessionSummary], total: 1, limit: 50, offset: 0 }))
      .mockResolvedValueOnce(okJson({ success: true }))
      .mockResolvedValueOnce(okJson({ success: true }));

    await listUserSessions("s1");
    await revokeUserSession("s1", "sess-1");
    await revokeUserSessions("s1");

    const calls = fetchMock.mock.calls as [string, RequestInit][];
    expect(calls[0]?.[0]).toBe("http://auth.test:8082/auth/api/v1/admin/users/s1/sessions?limit=50&offset=0");
    expect(calls[0]?.[1].headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(calls[1]?.[0]).toBe(
      "http://auth.test:8082/auth/api/v1/admin/users/s1/sessions/sess-1",
    );
    expect(calls[1]?.[1].method).toBe("DELETE");
    expect(calls[2]?.[0]).toBe(
      "http://auth.test:8082/auth/api/v1/admin/users/s1/sessions/revoke-all",
    );
    expect(calls[2]?.[1].method).toBe("POST");
  });

  it("upserts a first-party client through the management API", async () => {
    const client = {
      clientId: "app",
      name: "Web app",
      kind: "first_party",
      enabled: true,
      canIntrospect: false,
      createdAt: "",
      updatedAt: "",
      audiences: ["app"],
      scopes: {},
    };
    fetchMock.mockResolvedValue(okJson(client));
    await upsertClient("app", {
      name: "Web app",
      kind: "first_party",
      enabled: true,
      audiences: ["app"],
      scopes: {},
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/admin/clients/app");
    expect(init.method).toBe("PUT");
    expect(init.headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(JSON.parse(String(init.body))).toEqual({
      name: "Web app",
      kind: "first_party",
      enabled: true,
      audiences: ["app"],
      scopes: {},
    });
  });

  it("lists and revokes sessions with the opaque session token", async () => {
    fetchMock.mockResolvedValue(okJson({ items: [sessionSummary], total: 1, limit: 50, offset: 0 }));
    const list = await listSessions("session-token");
    expect(list.items).toEqual([sessionSummary]);
    const [listUrl, listInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(listUrl).toBe("http://auth.test:8082/auth/api/v1/sessions?limit=50&offset=0");
    expect(listInit.headers).toMatchObject({ authorization: "Bearer session-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await revokeSession("session-token", "sess-1");
    const [revokeUrl, revokeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(revokeUrl).toBe("http://auth.test:8082/auth/api/v1/sessions/sess-1");
    expect(revokeInit.method).toBe("DELETE");
    expect(revokeInit.headers).toMatchObject({ authorization: "Bearer session-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await revokeOtherSessions("session-token");
    const [othersUrl, othersInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(othersUrl).toBe("http://auth.test:8082/auth/api/v1/sessions/revoke-others");
    expect(othersInit.method).toBe("POST");
    expect(othersInit.headers).toMatchObject({ authorization: "Bearer session-token" });
  });

  it("reads and revokes the current session", async () => {
    fetchMock.mockResolvedValue(okJson({ session: sessionInfo, user: identity }));
    await expect(getCurrentSession("session-token")).resolves.toEqual({
      session: sessionInfo,
      user: identity,
    });
    const [currentUrl, currentInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(currentUrl).toBe("http://auth.test:8082/auth/api/v1/sessions/current");
    expect(currentInit.headers).toMatchObject({ authorization: "Bearer session-token" });

    fetchMock.mockResolvedValue(okJson({ success: true }));
    await logout("session-token");
    const [logoutUrl, logoutInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(logoutUrl).toBe("http://auth.test:8082/auth/api/v1/sessions/current");
    expect(logoutInit.method).toBe("DELETE");
  });

  it("mints an access token from the current session", async () => {
    fetchMock.mockResolvedValue(
      okJson({
        token: "jwt",
        expiresAt: 1893456000,
        audience: "app",
        scopes: ["profile:read"],
        sessionId: "sess-1",
      }),
    );
    await expect(mintAccessToken("session-token", "app", ["profile:read"], 60)).resolves.toEqual({
      token: "jwt",
      expiresAt: 1893456000,
      audience: "app",
      scopes: ["profile:read"],
      sessionId: "sess-1",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/sessions/current/access-tokens");
    expect(init.headers).toMatchObject({ authorization: "Bearer session-token" });
    expect(JSON.parse(String(init.body))).toEqual({
      audience: "app",
      scopes: ["profile:read"],
      ttlSeconds: 60,
    });
  });

  it("rejects a malformed session list", async () => {
    fetchMock.mockResolvedValue(okJson({ items: [{ familyId: "fam-1" }] }));
    await expect(listSessions("session-token")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("rejects a session summary without the current marker", async () => {
    const withoutCurrent: Record<string, unknown> = { ...sessionSummary };
    delete withoutCurrent.current;
    fetchMock.mockResolvedValue(okJson({ items: [withoutCurrent], total: 1, limit: 50, offset: 0 }));
    await expect(listSessions("session-token")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("confirms an account token through the admin path", async () => {
    fetchMock.mockResolvedValue(
      okJson({ sub: "s1", username: "alice", purpose: "verify" }),
    );
    await expect(
      confirmAccountToken("one-time-token", "verify", "203.0.113.7"),
    ).resolves.toEqual({ sub: "s1", username: "alice", purpose: "verify" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/admin/account-tokens/confirm");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      authorization: "Bearer service-token",
      "x-client-ip": "203.0.113.7",
    });
    expect(JSON.parse(String(init.body))).toEqual({ token: "one-time-token", purpose: "verify" });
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

  it("returns the purge branch metadata", async () => {
    fetchMock.mockResolvedValue(okJson({ success: true, purged: true }));
    await expect(purgeUser("s1")).resolves.toEqual({ success: true, purged: true });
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

  it("lists users with pagination through the admin path", async () => {
    const page = { items: [identity], total: 1, limit: 5, offset: 0 };
    fetchMock.mockResolvedValue(okJson(page));
    await expect(listUsers(5, 0)).resolves.toEqual(page);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/admin/users?limit=5&offset=0");
  });

  it("searches live users with bounded query, limit, and truncation metadata", async () => {
    const nextCursor = Buffer.from(
      JSON.stringify({ v: 1, deleted: false, at: 1_700_000_000, sub: "s1" }),
    ).toString("base64url");
    fetchMock.mockResolvedValueOnce(
      okJson({ items: [identity], total: 250, limit: 100, offset: 0, nextCursor }),
    );
    await expect(searchUsers("  alice  ")).resolves.toEqual({
      items: [identity],
      total: 250,
      limit: 100,
      truncated: true,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://auth.test:8082/auth/api/v1/admin/users?q=alice&limit=100",
    );
    expect(init.headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(url).not.toContain("deleted=");

    fetchMock.mockResolvedValueOnce(
      okJson({ items: [identity], total: 1, limit: 5, offset: 0 }),
    );
    await expect(searchUsers("alice", { limit: 5 })).resolves.toEqual({
      items: [identity],
      total: 1,
      limit: 5,
      truncated: false,
    });
  });

  it("rejects invalid user search queries and limits before calling auth", async () => {
    for (const query of ["", "   ", "a".repeat(129), "é".repeat(65)]) {
      await expect(searchUsers(query)).rejects.toMatchObject({
        name: "AuthServiceError",
        status: 0,
      });
    }
    for (const limit of [0, 101, 1.5]) {
      await expect(searchUsers("alice", { limit })).rejects.toMatchObject({
        name: "AuthServiceError",
        status: 0,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests a scoped capability with the session token", async () => {
    fetchMock.mockResolvedValue(
      okJson({
        token: "capability-jwt",
        jti: "jti-1",
        expiresAt: 1893456000,
        purpose: "media_read_asset",
        audience: "media",
        sub: "user:s1",
      }),
    );
    await expect(
      mintCapability(
        "session-token",
        "media_read_asset",
        { asset_id: "a".repeat(64) },
        120,
        { timeoutMs: 2500 },
      ),
    ).resolves.toEqual({
      token: "capability-jwt",
      jti: "jti-1",
      expiresAt: 1893456000,
      purpose: "media_read_asset",
      audience: "media",
      sub: "user:s1",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/capabilities");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer session-token" });
    expect(JSON.parse(String(init.body))).toEqual({
      purpose: "media_read_asset",
      claims: { asset_id: "a".repeat(64) },
      ttlSeconds: 120,
    });
  });

  it("rejects a malformed capability response", async () => {
    fetchMock.mockResolvedValue(okJson({ token: "jwt", purpose: "media_read_asset" }));
    await expect(
      mintCapability("session-token", "media_read_asset", { asset_id: "a".repeat(64) }),
    ).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  const purposeWire = {
    name: "media_read_asset",
    audience: "media",
    description: "Read an asset.",
    defaultTtlSeconds: 600,
    maxTtlSeconds: 3600,
    claimSchema: JSON.stringify({
      required: ["asset_id"],
      properties: { asset_id: { type: "string", pattern: "^[a-f0-9]{64}$" } },
    }),
    revocable: false,
    requireIntrospection: false,
    maxMintsPerMinute: 6000,
    enabled: true,
    createdAt: "2026-12-11T00:00:00Z",
    updatedAt: "2026-12-11T00:00:00Z",
    serviceMinters: [],
    sessionMinters: ["app"],
  };

  it("reads a purpose and parses its canonical claim schema", async () => {
    fetchMock.mockResolvedValue(okJson(purposeWire));
    await expect(getCapabilityPurpose("media_read_asset")).resolves.toMatchObject({
      name: "media_read_asset",
      claimSchema: {
        required: ["asset_id"],
        properties: { asset_id: { type: "string", pattern: "^[a-f0-9]{64}$" } },
      },
      sessionMinters: ["app"],
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/media_read_asset",
    );
    expect(init.headers).toMatchObject({ authorization: "Bearer service-token" });
  });

  it("returns null for an absent purpose and rejects an invalid schema string", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: "not_found" }),
      json: async () => ({ error: "not_found" }),
    });
    await expect(getCapabilityPurpose("media_read_asset")).resolves.toBeNull();

    fetchMock.mockResolvedValue(okJson({ ...purposeWire, claimSchema: "not-json" }));
    await expect(getCapabilityPurpose("media_read_asset")).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("upserts a purpose with an object claim schema", async () => {
    fetchMock.mockResolvedValue(okJson(purposeWire));
    const input = {
      audience: "media",
      description: "Read an asset.",
      defaultTtlSeconds: 600,
      maxTtlSeconds: 3600,
      claimSchema: {
        required: ["asset_id"],
        properties: { asset_id: { type: "string", pattern: "^[a-f0-9]{64}$" } },
      },
      revocable: false,
      requireIntrospection: false,
      maxMintsPerMinute: 6000,
      enabled: true,
      serviceMinters: [],
      sessionMinters: ["app"],
    };
    await expect(upsertCapabilityPurpose("media_read_asset", input)).resolves.toMatchObject({
      name: "media_read_asset",
      claimSchema: input.claimSchema,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/media_read_asset",
    );
    expect(init.method).toBe("PUT");
    expect(init.headers).toMatchObject({ authorization: "Bearer service-token" });
    expect(JSON.parse(String(init.body))).toEqual(input);
  });

  it("adds minters as a union and leaves compatible sets untouched", async () => {
    fetchMock.mockResolvedValueOnce(
      okJson({ ...purposeWire, sessionMinters: ["app", "reports"], serviceMinters: ["worker"] }),
    );
    fetchMock.mockResolvedValueOnce(
      okJson({
        ...purposeWire,
        sessionMinters: ["app", "reports", "partner"],
        serviceMinters: ["worker", "cleanup"],
      }),
    );

    await addCapabilityPurposeMinters("media_read_asset", {
      sessionMinters: ["app", "partner"],
      serviceMinters: ["cleanup"],
    });

    const [putUrl, putInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(putUrl).toBe(
      "http://auth.test:8082/auth/api/v1/admin/capability-purposes/media_read_asset/minters",
    );
    expect(putInit.method).toBe("PUT");
    expect(JSON.parse(String(putInit.body))).toEqual({
      sessionMinters: ["app", "reports", "partner"],
      serviceMinters: ["worker", "cleanup"],
    });

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(
      okJson({ ...purposeWire, sessionMinters: ["app", "reports"] }),
    );
    await addCapabilityPurposeMinters("media_read_asset", {
      sessionMinters: ["app"],
      serviceMinters: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("updates the signed-in display name with a bearer session, name-only body, client IP, and timeout", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(okJson({ ...identity, name: "Alice Renamed" }));
    const updated = await updateOwnProfile(
      "session-token",
      { name: "Alice Renamed" },
      { timeoutMs: 10_000, clientIp: "203.0.113.7" },
    );
    expect(updated.name).toBe("Alice Renamed");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://auth.test:8082/auth/api/v1/me");
    expect(init.method).toBe("PATCH");
    expect(init.headers).toMatchObject({
      authorization: "Bearer session-token",
      "x-client-ip": "203.0.113.7",
      "content-type": "application/json",
    });
    expect(init.headers).not.toHaveProperty("x-api-token");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Alice Renamed" });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([10_000]);
    timeout.mockRestore();
  });

  it("omits the client-IP header and uses the default timeout when options are absent", async () => {
    fetchMock.mockResolvedValue(okJson(identity));
    await updateOwnProfile("session-token", { name: "Alice" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("x-client-ip");
    expect(JSON.parse(String(init.body))).toEqual({ name: "Alice" });
  });

  it("rejects a malformed profile response without leaking the service body", async () => {
    fetchMock.mockResolvedValue(okJson({ sub: "s1" }));
    await expect(updateOwnProfile("session-token", { name: "Alice" })).rejects.toMatchObject({
      name: "AuthServiceError",
      status: 0,
      message: "invalid auth service response",
    });
  });

  it("forwards optional lookup timeouts for getUser and findUserByUsername", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock
      .mockResolvedValueOnce(okJson(identity))
      .mockResolvedValueOnce(okJson({ items: [identity], total: 1, limit: 1, offset: 0 }));
    await getUser("s1", { timeoutMs: 1_250 });
    await findUserByUsername("alice", { timeoutMs: 2_000 });
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([1_250, 2_000]);
    timeout.mockRestore();
  });
});
