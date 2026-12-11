import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({ getUser: vi.fn() }));
vi.mock("./db", () => ({ getAllUserRoles: vi.fn() }));

import { getUser, type IdentityUser } from "./auth-client";
import { getAllUserRoles } from "./db";
import { countUsableAdmins } from "./admin-roster";

const mockGetUser = vi.mocked(getUser);
const mockGetAllUserRoles = vi.mocked(getAllUserRoles);

function identity(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub: "sub",
    username: "user",
    name: "User",
    isActive: true,
    bannedUntil: null,
    banReason: null,
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("countUsableAdmins", () => {
  it("counts only live, active, unbanned admins", async () => {
    mockGetAllUserRoles.mockReturnValue({ a: "admin", b: "admin", c: "guest", d: "admin" });
    mockGetUser.mockImplementation(async (sub: string) => {
      if (sub === "a") return identity({ sub: "a" });
      if (sub === "b") return identity({ sub: "b", isActive: false });
      return identity({ sub: "d", bannedUntil: 2000 });
    });

    expect(await countUsableAdmins(1000)).toBe(1);
    expect(mockGetUser).toHaveBeenCalledTimes(3);
    expect(mockGetUser).not.toHaveBeenCalledWith("c");
  });

  it("does not count banned admins once the ban lifts", async () => {
    mockGetAllUserRoles.mockReturnValue({ a: "admin" });
    mockGetUser.mockResolvedValue(identity({ bannedUntil: 999 }));
    expect(await countUsableAdmins(1000)).toBe(1);
  });

  it("fails closed when an identity lookup fails", async () => {
    mockGetAllUserRoles.mockReturnValue({ a: "admin", b: "admin" });
    mockGetUser.mockRejectedValueOnce(new Error("404")).mockResolvedValueOnce(identity({ sub: "b" }));
    expect(await countUsableAdmins(1000)).toBe(1);
  });

  it("returns zero without calling the auth service when no admin rows exist", async () => {
    mockGetAllUserRoles.mockReturnValue({ guest: "guest" });
    expect(await countUsableAdmins()).toBe(0);
    expect(mockGetUser).not.toHaveBeenCalled();
  });
});
