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
    createUser: vi.fn(),
    findUserByUsername: vi.fn(),
    listUsers: vi.fn(),
    resetUserPassword: vi.fn(),
    AuthServiceError,
  };
});
vi.mock("@/lib/db", () => ({ setUserRole: vi.fn() }));

import {
  AuthServiceError,
  createUser,
  findUserByUsername,
  listUsers,
  resetUserPassword,
} from "@/lib/auth-client";
import { setUserRole } from "@/lib/db";
import { ensureInitialAdminWithRetry } from "./initial-admin";

const mockFind = vi.mocked(findUserByUsername);
const mockList = vi.mocked(listUsers);
const mockCreate = vi.mocked(createUser);
const mockSetRole = vi.mocked(setUserRole);
const mockResetPassword = vi.mocked(resetUserPassword);

const noSleep = async (): Promise<void> => {};

function identity(sub: string, username: string) {
  return {
    sub,
    username,
    bannedUntil: null,
    banReason: null,
    name: username,
    isActive: true,
    createdAt: "",
    updatedAt: "",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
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
    expect(mockCreate).toHaveBeenCalledWith({
      username: "admin",
      name: "Admin",
      password: "s3cret-password",
    });
    expect(mockSetRole).toHaveBeenCalledWith("sub-1", "admin");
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

  it("reports unavailable when the enforced password is rejected by policy", async () => {
    mockFind.mockResolvedValue(identity("sub-9", "admin"));
    mockResetPassword.mockRejectedValue(new AuthServiceError(400, "password_too_short"));

    expect(await ensureInitialAdminWithRetry(3, 1, noSleep)).toEqual({
      status: "unavailable",
      username: "admin",
    });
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
