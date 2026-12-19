import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, getUser: vi.fn() };
});
vi.mock("@/lib/db", () => ({ getUserRoles: vi.fn() }));

import { AuthServiceError, getUser, type IdentityUser } from "@/lib/auth-client";
import { getUserRoles } from "@/lib/db";
import { LABEL_DEADLINE_MS, resolveUserLabels } from "./labels";

const mockGetUser = vi.mocked(getUser);
const mockGetUserRoles = vi.mocked(getUserRoles);

function identity(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub: "sub-other",
    username: "other.user",
    name: "Other User",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    ...overrides,
  };
}

const viewer = { sub: "sub-viewer", username: "viewer" };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetUserRoles.mockReturnValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveUserLabels", () => {
  it("derives the viewer as You without a lookup and never an Admin badge", async () => {
    mockGetUserRoles.mockReturnValue({ "sub-viewer": "admin" });
    const labels = await resolveUserLabels(["sub-viewer", "sub-viewer"], viewer);
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(labels.get("sub-viewer")).toEqual({
      label: "You",
      admin: false,
      canReply: true,
      username: "viewer",
    });
  });

  it("resolves live display names, usernames, and role-backed Admin badges", async () => {
    mockGetUser.mockImplementation(async (sub) => {
      if (sub === "sub-admin") return identity({ sub, username: "admin", name: "Admin User" });
      return identity({ sub, username: "guest.user", name: "Guest User" });
    });
    mockGetUserRoles.mockReturnValue({ "sub-admin": "admin", "sub-guest": "guest" });
    const labels = await resolveUserLabels(["sub-admin", "sub-guest", "sub-admin"], viewer);
    expect(mockGetUser).toHaveBeenCalledTimes(2);
    expect(mockGetUserRoles).toHaveBeenCalledWith(["sub-admin", "sub-guest"]);
    expect(labels.get("sub-admin")).toEqual({
      label: "Admin User",
      admin: true,
      canReply: true,
      username: "admin",
    });
    expect(labels.get("sub-guest")).toEqual({
      label: "Guest User",
      admin: false,
      canReply: true,
      username: "guest.user",
    });
  });

  it("marks banned/inactive identities as non-replyable while keeping their resolved name", async () => {
    mockGetUser.mockImplementation(async (sub) =>
      identity({
        sub,
        name: "Banned User",
        bannedUntil: Math.floor(Date.now() / 1000) + 3600,
      }),
    );
    const labels = await resolveUserLabels(["sub-banned"], viewer);
    expect(labels.get("sub-banned")).toEqual({
      label: "Banned User",
      admin: false,
      canReply: false,
      username: "other.user",
    });
  });

  it("renders Former user for 404 or deleted accounts and App user for empty names", async () => {
    mockGetUser.mockImplementation(async (sub) => {
      if (sub === "sub-404") throw new AuthServiceError(404, "not_found");
      if (sub === "sub-deleted") return identity({ sub, deletedAt: "2026-01-01T00:00:00Z" });
      return identity({ sub, name: "   " });
    });
    mockGetUserRoles.mockReturnValue({ "sub-404": "admin", "sub-deleted": "admin", "sub-empty": "admin" });
    const labels = await resolveUserLabels(["sub-404", "sub-deleted", "sub-empty"], viewer);
    expect(labels.get("sub-404")).toEqual({
      label: "Former user",
      admin: false,
      canReply: false,
    });
    expect(labels.get("sub-deleted")).toEqual({
      label: "Former user",
      admin: false,
      canReply: false,
    });
    expect(labels.get("sub-empty")).toEqual({
      label: "App user",
      admin: false,
      canReply: true,
      username: "other.user",
    });
  });

  it("degrades non-404 failures to App user and logs one sanitized warning without subs or names", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetUser.mockRejectedValue(new AuthServiceError(503, "SECRET upstream detail"));
    const labels = await resolveUserLabels(["sub-secret-1", "sub-secret-2"], viewer);
    expect(labels.get("sub-secret-1")).toEqual({
      label: "App user",
      admin: false,
      canReply: false,
    });
    expect(labels.get("sub-secret-2")?.label).toBe("App user");
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("source=auth status=503 code=auth_unavailable");
    expect(logged).not.toContain("sub-secret");
    expect(logged).not.toContain("SECRET");
    expect(logged).not.toContain("other.user");
  });

  it("omits all badges when the local role lookup fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetUser.mockResolvedValue(identity({ sub: "sub-admin", name: "Admin User" }));
    mockGetUserRoles.mockImplementation(() => {
      throw new Error("db failed");
    });
    const labels = await resolveUserLabels(["sub-admin"], viewer);
    expect(labels.get("sub-admin")).toEqual({
      label: "Admin User",
      admin: false,
      canReply: true,
      username: "other.user",
    });
    expect(warn).toHaveBeenCalled();
  });

  it("passes remaining-deadline per-call timeouts bounded by the shared 3 s budget", async () => {
    const timeoutSpy = vi.spyOn(Date, "now").mockReturnValue(10_000);
    mockGetUser.mockResolvedValue(identity({ sub: "sub-a" }));
    await resolveUserLabels(["sub-a"], viewer, 10_000 + LABEL_DEADLINE_MS);
    expect(mockGetUser).toHaveBeenCalledWith("sub-a", { timeoutMs: 3_000 });
    timeoutSpy.mockRestore();
  });

  it("skips queued lookups once the shared deadline passes", async () => {
    let now = 10_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    mockGetUser.mockImplementation(async (sub) => {
      now += 5_000;
      return identity({ sub });
    });
    const labels = await resolveUserLabels(
      ["sub-a", "sub-b", "sub-c"],
      viewer,
      11_000,
    );
    expect(mockGetUser).toHaveBeenCalledTimes(1);
    expect(labels.get("sub-b")?.label).toBe("App user");
    expect(labels.get("sub-c")?.label).toBe("App user");
  });

  it("caps concurrent lookups at eight", async () => {
    const pending: Array<() => void> = [];
    let active = 0;
    let maxActive = 0;
    mockGetUser.mockImplementation((sub) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<IdentityUser>((resolve) => {
        pending.push(() => {
          active -= 1;
          resolve(identity({ sub, name: `Name ${sub}` }));
        });
      });
    });
    const subs = Array.from({ length: 12 }, (_, index) => `sub-${index}`);
    const promise = resolveUserLabels(subs, viewer, Date.now() + 60_000);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(active).toBe(8);
    expect(mockGetUser).toHaveBeenCalledTimes(8);
    while (pending.length > 0) {
      pending.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const labels = await promise;
    expect(maxActive).toBeLessThanOrEqual(8);
    expect(mockGetUser).toHaveBeenCalledTimes(12);
    expect(labels.get("sub-11")?.label).toBe("Name sub-11");
  });
});
