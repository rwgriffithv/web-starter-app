import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-client", async () => {
  class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  }
  return {
    configuredClientId: vi.fn(() => "app"),
    createUser: vi.fn(),
    findClient: vi.fn(),
    findDeletedUserByUsername: vi.fn(),
    findUserByUsername: vi.fn(),
    listUsers: vi.fn(),
    resetUserPassword: vi.fn(),
    setUserActive: vi.fn(),
    upsertClient: vi.fn(),
    AuthServiceError,
  };
});
vi.mock("@/lib/db", () => ({ setUserRole: vi.fn() }));

import {
  AuthServiceError,
  configuredClientId,
  createUser,
  findClient,
  findDeletedUserByUsername,
  findUserByUsername,
  listUsers,
  resetUserPassword,
  setUserActive,
  upsertClient,
} from "@/lib/auth-client";
import { setUserRole } from "@/lib/db";
import { ensureFirstPartyClient, ensureInitialAdminWithRetry } from "./initial-admin";

const mockClientId = vi.mocked(configuredClientId);
const mockFind = vi.mocked(findUserByUsername);
const mockFindClient = vi.mocked(findClient);
const mockFindDeleted = vi.mocked(findDeletedUserByUsername);
const mockList = vi.mocked(listUsers);
const mockCreate = vi.mocked(createUser);
const mockSetRole = vi.mocked(setUserRole);
const mockResetPassword = vi.mocked(resetUserPassword);
const mockSetActive = vi.mocked(setUserActive);
const mockUpsertClient = vi.mocked(upsertClient);

const noSleep = async (): Promise<void> => {};

function identity(
  sub: string,
  username: string,
  overrides: { isActive?: boolean; bannedUntil?: number | null } = {},
) {
  return {
    sub,
    username,
    bannedUntil: overrides.bannedUntil ?? null,
    banReason: null,
    name: username,
    isActive: overrides.isActive ?? true,
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindDeleted.mockResolvedValue(null);
  mockClientId.mockReturnValue("app");
  mockFindClient.mockResolvedValue(null);
  mockUpsertClient.mockResolvedValue({
    clientId: "app",
    name: "Web app",
    kind: "first_party",
    enabled: true,
    canIntrospect: false,
    createdAt: "",
    updatedAt: "",
    audiences: ["app"],
    scopes: {},
  });
  vi.stubEnv("ADMIN_USERNAME", "admin");
  vi.stubEnv("ADMIN_PASSWORD", "s3cret-password");
  vi.stubEnv("ADMIN_NAME", "");
  vi.stubEnv("AUTH_API_TOKEN", "test-token");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ensureInitialAdminWithRetry", () => {
  it("creates the first admin and grants the admin role when auth is empty", async () => {
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 });
    mockCreate.mockResolvedValue(identity("sub-1", "admin"));

    const result = await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(result).toEqual({ status: "created", username: "admin" });
    expect(mockUpsertClient).toHaveBeenCalledWith("app", expect.objectContaining({
      kind: "first_party",
      enabled: true,
      audiences: ["app"],
    }));
    expect(mockCreate).toHaveBeenCalledWith({
      username: "admin",
      name: "Admin",
      password: "s3cret-password",
    });
    expect(mockSetRole).toHaveBeenCalledWith("sub-1", "admin");
  });

  it("registers the first-party client independently of account seeding", async () => {
    await ensureFirstPartyClient();
    expect(mockFindClient).toHaveBeenCalledWith("app");
    expect(mockUpsertClient).toHaveBeenCalledWith("app", {
      name: "Web app",
      kind: "first_party",
      enabled: true,
      audiences: ["app"],
      scopes: {},
    });
  });

  it("leaves an existing operator-managed client untouched", async () => {
    mockFindClient.mockResolvedValue({
      clientId: "app",
      name: "Operator app",
      kind: "first_party",
      enabled: false,
      canIntrospect: false,
      createdAt: "",
      updatedAt: "",
      audiences: ["app", "reports"],
      scopes: { app: ["profile:read"] },
    });
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 });
    mockCreate.mockResolvedValue(identity("sub-1", "admin"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "created",
      username: "admin",
    });
    expect(mockUpsertClient).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("leaving operator-managed settings unchanged"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("client is disabled"));
    warn.mockRestore();
  });

  it("fails closed when ADMIN_USERNAME is missing in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_USERNAME", "");
    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "",
    });
    expect(mockFind).not.toHaveBeenCalled();
  });

  it("fails closed when both credentials are missing in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_USERNAME", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "",
    });
    expect(mockFind).not.toHaveBeenCalled();
  });

  it("uses the dev-only default when ADMIN_USERNAME is missing in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("ADMIN_USERNAME", "");
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 });
    mockCreate.mockResolvedValue(identity("sub-1", "admin"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "created",
      username: "admin",
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("dev-only default"));
    warn.mockRestore();
  });

  it("names .env.seed when enforcing the password", async () => {
    mockFind.mockResolvedValue(identity("sub-9", "admin"));
    mockResetPassword.mockResolvedValue({ success: true, changed: true });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(".env.seed"));
    log.mockRestore();
  });

  it("ensures the role and enforces the password for an existing env admin", async () => {
    mockFind.mockResolvedValue(identity("sub-9", "admin"));
    mockResetPassword.mockResolvedValue({ success: true, changed: false });

    const result = await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(result).toEqual({ status: "exists", username: "admin" });
    expect(mockSetRole).toHaveBeenCalledWith("sub-9", "admin");
    expect(mockResetPassword).toHaveBeenCalledWith("sub-9", "s3cret-password");
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  it("refuses to unban an actively banned configured account", async () => {
    mockFind.mockResolvedValue(
      identity("sub-9", "admin", { bannedUntil: Math.floor(Date.now() / 1000) + 3600 }),
    );

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "admin",
    });
    expect(mockResetPassword).not.toHaveBeenCalled();
    expect(mockSetRole).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("enforces the password, reactivates, then grants the role", async () => {
    mockFind.mockResolvedValue(identity("sub-9", "admin", { isActive: false }));
    mockSetActive.mockResolvedValue(identity("sub-9", "admin"));
    mockResetPassword.mockResolvedValue({ success: true, changed: true });

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "exists",
      username: "admin",
    });

    expect(mockSetActive).toHaveBeenCalledWith("sub-9", true);
    expect(mockResetPassword).toHaveBeenCalledWith("sub-9", "s3cret-password");
    expect(mockSetRole).toHaveBeenCalledWith("sub-9", "admin");

    const resetOrder = mockResetPassword.mock.invocationCallOrder[0];
    const activateOrder = mockSetActive.mock.invocationCallOrder[0];
    const roleOrder = mockSetRole.mock.invocationCallOrder[0];
    expect(resetOrder).toBeDefined();
    expect(activateOrder).toBeDefined();
    expect(roleOrder).toBeDefined();
    expect(resetOrder!).toBeLessThan(activateOrder!);
    expect(activateOrder!).toBeLessThan(roleOrder!);
  });

  it("leaves an inactive account inactive when password enforcement fails", async () => {
    mockFind.mockResolvedValue(identity("sub-9", "admin", { isActive: false }));
    mockResetPassword.mockRejectedValue(new AuthServiceError(400, "password_too_short"));

    expect(await ensureInitialAdminWithRetry(2, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "admin",
    });
    expect(mockResetPassword).toHaveBeenCalledWith("sub-9", "s3cret-password");
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockSetRole).not.toHaveBeenCalled();
  });

  it("refuses a username reserved by a soft-deleted account", async () => {
    mockFind.mockResolvedValue(null);
    mockFindDeleted.mockResolvedValue(identity("sub-old", "admin"));

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "admin",
    });
    expect(mockList).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSetRole).not.toHaveBeenCalled();
  });

  it("reports a rejected password enforcement as a reset, not creation", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mockFind.mockResolvedValue(identity("sub-9", "admin"));
      mockResetPassword.mockRejectedValue(new AuthServiceError(400, "password_too_short"));

      expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
        status: "unavailable",
        username: "admin",
      });
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Password enforcement"));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("ADMIN_PASSWORD"));
      expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining("First-admin creation"));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("reports a service-token rejection without blaming the password policy", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mockFind.mockRejectedValue(new AuthServiceError(401, "unauthorized"));

      expect(await ensureInitialAdminWithRetry(2, 1, noSleep)).toEqual({
        status: "unavailable",
        username: "admin",
      });
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("AUTH_API_TOKEN"));
      expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining("password policy"));
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("respects existing accounts when the env admin does not exist", async () => {
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [identity("sub-2", "someone")], total: 3, limit: 1, offset: 0 });

    const result = await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(result).toEqual({ status: "skipped-existing-users", username: "admin" });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSetRole).not.toHaveBeenCalled();
  });

  it("skips without touching the auth service when no password is configured", async () => {
    vi.stubEnv("ADMIN_PASSWORD", "");
    const result = await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(result).toEqual({ status: "skipped-no-password", username: "admin" });
    expect(mockFind).not.toHaveBeenCalled();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("does not retry non-transient rejections (e.g. password below policy)", async () => {
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 });
    mockCreate.mockRejectedValue(new AuthServiceError(400, "password_too_short"));

    const result = await ensureInitialAdminWithRetry(5, 1, noSleep);
    expect(result).toEqual({ status: "unavailable", username: "admin" });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("retries then reports unavailable when auth stays unreachable", async () => {
    mockFind.mockRejectedValue(new Error("connect ECONNREFUSED"));
    const result = await ensureInitialAdminWithRetry(3, 1, noSleep);
    expect(result).toEqual({ status: "unavailable", username: "admin" });
    expect(mockFind).toHaveBeenCalledTimes(3);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("reports a soft-deleted or concurrent username instead of a policy error", async () => {
    mockFind.mockResolvedValue(null);
    mockList.mockResolvedValue({ items: [], total: 0, limit: 1, offset: 0 });
    mockCreate.mockRejectedValue(new AuthServiceError(409, "username_taken"));

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "admin",
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("fails fast without retrying when AUTH_API_TOKEN is missing", async () => {
    vi.stubEnv("AUTH_API_TOKEN", "");
    const result = await ensureInitialAdminWithRetry(5, 1, noSleep);
    expect(result).toEqual({ status: "unavailable", username: "admin" });
    expect(mockFind).not.toHaveBeenCalled();
  });
});
