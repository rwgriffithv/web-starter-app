import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, searchUsers: vi.fn(), getUser: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return { ...actual, getModerationDirectory: vi.fn(), logMessageFailure: vi.fn() };
});

import {
  AuthServiceError,
  getUser,
  searchUsers,
  type IdentityUser,
} from "@/lib/auth-client";
import {
  MessageServiceError,
  getModerationDirectory,
  logMessageFailure,
  type ModerationDirectoryPage,
} from "@/lib/message-client";
import {
  MODERATION_DIRECTORY_HYDRATION_CONCURRENCY,
  MODERATION_DIRECTORY_MAX_PAGE,
  MODERATION_DIRECTORY_PAGE_SIZE,
  directoryStateEntries,
  hasModerationDirectoryControls,
  loadModerationDirectory,
  moderationDirectoryHref,
  parseModerationDirectoryParams,
} from "./directory";

const mockSearch = vi.mocked(searchUsers);
const mockGetUser = vi.mocked(getUser);
const mockDirectory = vi.mocked(getModerationDirectory);
const mockLog = vi.mocked(logMessageFailure);

function identity(sub: string, overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub,
    username: `${sub}-username`,
    name: `${sub} Name`,
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    ...overrides,
  };
}

function directoryPage(
  subs: string[],
  overrides: Partial<ModerationDirectoryPage> = {},
): ModerationDirectoryPage {
  return {
    users: subs.map((authSub, index) => ({
      authSub,
      activeBan: null,
      unacknowledgedWarnings: 1,
      totalWarnings: 2,
      lastWarningAt: 1_700_000_000 + index,
      lastBannedAt: null,
    })),
    total: subs.length,
    limit: MODERATION_DIRECTORY_PAGE_SIZE,
    offset: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("moderation directory parameter parsing", () => {
  it("defaults and normalizes directory GET params", () => {
    expect(parseModerationDirectoryParams({})).toEqual({
      q: "",
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
      page: 1,
    });
    expect(
      parseModerationDirectoryParams({
        q: "  alice  ",
        banStatus: "active",
        warningStatus: "none",
        minWarnings: "3",
        sort: "ban_expiry",
        dir: "asc",
        page: "4",
      }),
    ).toEqual({
      q: "alice",
      banStatus: "active",
      warningStatus: "none",
      minWarnings: 3,
      sort: "ban_expiry",
      direction: "asc",
      page: 4,
    });
  });

  it("normalizes invalid, repeated, and oversized scalar params", () => {
    expect(
      parseModerationDirectoryParams({
        q: ["alice", "bob"],
        banStatus: ["active", "none"],
        warningStatus: "revoked",
        minWarnings: "-1",
        sort: "username",
        dir: "up",
        page: "0",
      }),
    ).toEqual({
      q: "",
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
      page: 1,
    });
    expect(parseModerationDirectoryParams({ q: "a".repeat(128) }).q).toBe("a".repeat(128));
    expect(parseModerationDirectoryParams({ q: "a".repeat(129) }).q).toBe("");
    expect(parseModerationDirectoryParams({ q: "é".repeat(65) }).q).toBe("");
    expect(parseModerationDirectoryParams({ minWarnings: "1.5" }).minWarnings).toBe(0);
    expect(parseModerationDirectoryParams({ minWarnings: "1000001" }).minWarnings).toBe(
      1_000_000,
    );
    expect(parseModerationDirectoryParams({ page: "999999999999999999999" }).page).toBe(
      MODERATION_DIRECTORY_MAX_PAGE,
    );
    expect(parseModerationDirectoryParams({ page: "1.5" }).page).toBe(1);
  });
});

describe("moderation directory URL helpers", () => {
  const base = parseModerationDirectoryParams({});

  it("omits default state and preserves directory params in links", () => {
    expect(directoryStateEntries(base)).toEqual([]);
    expect(hasModerationDirectoryControls(base)).toBe(false);
    expect(moderationDirectoryHref("/admin/messages/moderation", base)).toBe(
      "/admin/messages/moderation",
    );

    const params = parseModerationDirectoryParams({
      q: "alice",
      banStatus: "active",
      warningStatus: "none",
      minWarnings: "2",
      sort: "total_warnings",
      dir: "asc",
      page: "3",
    });
    expect(directoryStateEntries(params)).toEqual([
      ["q", "alice"],
      ["banStatus", "active"],
      ["warningStatus", "none"],
      ["minWarnings", "2"],
      ["sort", "total_warnings"],
      ["dir", "asc"],
    ]);
    expect(hasModerationDirectoryControls(params)).toBe(true);
    expect(
      moderationDirectoryHref("/admin/messages/moderation", params, {
        preservePage: true,
        cursor: "cursor-1",
        user: "target-sub",
      }),
    ).toBe(
      "/admin/messages/moderation?q=alice&banStatus=active&warningStatus=none&minWarnings=2&sort=total_warnings&dir=asc&page=3&cursor=cursor-1&user=target-sub",
    );
    expect(
      moderationDirectoryHref("/admin/messages/moderation", params, { page: 4 }),
    ).toBe(
      "/admin/messages/moderation?q=alice&banStatus=active&warningStatus=none&minWarnings=2&sort=total_warnings&dir=asc&page=4",
    );
    expect(
      moderationDirectoryHref("/admin/messages/moderation", params),
    ).toBe(
      "/admin/messages/moderation?q=alice&banStatus=active&warningStatus=none&minWarnings=2&sort=total_warnings&dir=asc",
    );
  });
});

describe("loadModerationDirectory", () => {
  it("clamps an oversized page to the last page and refetches", async () => {
    const params = parseModerationDirectoryParams({ page: "5" });
    mockDirectory
      .mockResolvedValueOnce(directoryPage(["sub-a"], { total: 1, offset: 80 }))
      .mockResolvedValueOnce(directoryPage(["sub-a"], { total: 1, offset: 0 }));
    mockGetUser.mockResolvedValue(identity("sub-a"));
    const result = await loadModerationDirectory(params);
    expect(result).toMatchObject({ ok: true, effectivePage: 1, totalPages: 1 });
    expect(mockDirectory).toHaveBeenNthCalledWith(1, {
      limit: 20,
      offset: 80,
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
    });
    expect(mockDirectory).toHaveBeenNthCalledWith(2, {
      limit: 20,
      offset: 0,
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
    });
  });

  it("clamps to the offset cap page without exceeding the service offset limit", async () => {
    const params = parseModerationDirectoryParams({ page: "999999999" });
    expect(params.page).toBe(MODERATION_DIRECTORY_MAX_PAGE);
    mockDirectory
      .mockResolvedValueOnce(
        directoryPage([], { total: 2_000_000, offset: 1_000_000 }),
      )
      .mockResolvedValueOnce(
        directoryPage(["sub-a"], { total: 1_000_021, offset: 1_000_000 }),
      );
    mockGetUser.mockResolvedValue(identity("sub-a"));
    const result = await loadModerationDirectory(params);
    expect(mockDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 1_000_000 }),
    );
    expect(result).toMatchObject({
      ok: true,
      effectivePage: MODERATION_DIRECTORY_MAX_PAGE,
      totalPages: MODERATION_DIRECTORY_MAX_PAGE,
    });
  });

  it("reuses bounded auth search identities and reports truncation", async () => {
    mockSearch.mockResolvedValue({
      items: [identity("sub-a"), identity("sub-b")],
      total: 250,
      limit: 100,
      truncated: true,
    });
    mockDirectory.mockResolvedValue(directoryPage(["sub-a"]));
    const params = parseModerationDirectoryParams({ q: " alice " });
    const result = await loadModerationDirectory(params);
    expect(mockSearch).toHaveBeenCalledWith("alice", {
      limit: 100,
      timeoutMs: 3_000,
    });
    expect(mockDirectory).toHaveBeenCalledWith({
      authSubs: ["sub-a", "sub-b"],
      limit: 20,
      offset: 0,
      banStatus: "any",
      warningStatus: "any",
      minWarnings: 0,
      sort: "last_warning",
      direction: "desc",
    });
    expect(mockGetUser).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, searchTruncated: true, searchLimit: 100 });
    if (result.ok) {
      expect(result.identities.get("sub-a")).toMatchObject({
        state: "resolved",
        username: "sub-a-username",
      });
    }
  });

  it("fails closed on auth search errors without querying the directory", async () => {
    const error = new AuthServiceError(503, "auth service unavailable");
    mockSearch.mockRejectedValue(error);
    const result = await loadModerationDirectory(
      parseModerationDirectoryParams({ q: "alice" }),
    );
    expect(result).toEqual({ ok: false, source: "auth", error });
    expect(mockDirectory).not.toHaveBeenCalled();
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("passes an empty authSub set for a search with no matches", async () => {
    mockSearch.mockResolvedValue({ items: [], total: 0, limit: 100, truncated: false });
    mockDirectory.mockResolvedValue(directoryPage([], { total: 0 }));
    const result = await loadModerationDirectory(
      parseModerationDirectoryParams({ q: "nobody" }),
    );
    expect(mockDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ authSubs: [], offset: 0 }),
    );
    expect(result).toMatchObject({ ok: true, searchTruncated: false });
  });

  it("hydrates no-search identities with bounded timeout and fallback states", async () => {
    mockDirectory.mockResolvedValue(directoryPage(["sub-a", "sub-b", "sub-c", "sub-d"]));
    mockGetUser.mockImplementation(async (sub) => {
      if (sub === "sub-a") return identity("sub-a");
      if (sub === "sub-b") throw new AuthServiceError(404, "not_found");
      if (sub === "sub-c") throw new AuthServiceError(503, "auth service unavailable");
      return identity("different-sub");
    });
    const result = await loadModerationDirectory(parseModerationDirectoryParams({}));
    expect(mockGetUser).toHaveBeenCalledWith("sub-a", { timeoutMs: 3_000 });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.identities.get("sub-a")).toMatchObject({
        state: "resolved",
        username: "sub-a-username",
        name: "sub-a Name",
      });
      expect(result.identities.get("sub-b")).toEqual({ sub: "sub-b", state: "missing" });
      expect(result.identities.get("sub-c")).toEqual({ sub: "sub-c", state: "unavailable" });
      expect(result.identities.get("sub-d")).toEqual({ sub: "sub-d", state: "unavailable" });
    }
    expect(mockLog).toHaveBeenCalledTimes(1);
    expect(mockLog).toHaveBeenCalledWith(
      "admin moderation directory identity hydration",
      expect.objectContaining({ source: "auth" }),
    );
  });

  it("falls back deleted and 404 identities without noisy failure logs", async () => {
    mockDirectory.mockResolvedValue(directoryPage(["sub-deleted", "sub-missing"]));
    mockGetUser.mockImplementation(async (sub) => {
      if (sub === "sub-deleted") {
        return identity("sub-deleted", { deletedAt: "2026-01-02T00:00:00Z" });
      }
      throw new AuthServiceError(404, "not_found");
    });
    const result = await loadModerationDirectory(parseModerationDirectoryParams({}));
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.identities.get("sub-deleted")?.state).toBe("missing");
      expect(result.identities.get("sub-missing")?.state).toBe("missing");
    }
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("limits parallel identity hydration to the concurrency cap", async () => {
    const subs = Array.from({ length: MODERATION_DIRECTORY_HYDRATION_CONCURRENCY + 5 }, (_, i) =>
      `sub-${i}`,
    );
    mockDirectory.mockResolvedValue(directoryPage(subs, { total: subs.length }));
    let active = 0;
    let maxActive = 0;
    mockGetUser.mockImplementation(async (sub) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active -= 1;
      return identity(sub);
    });
    const result = await loadModerationDirectory(parseModerationDirectoryParams({}));
    expect(result).toMatchObject({ ok: true });
    expect(mockGetUser).toHaveBeenCalledTimes(subs.length);
    expect(maxActive).toBe(MODERATION_DIRECTORY_HYDRATION_CONCURRENCY);
  });

  it("returns message errors from directory queries", async () => {
    const error = new MessageServiceError({ source: "message", status: 503, code: "unavailable" });
    mockDirectory.mockRejectedValue(error);
    const result = await loadModerationDirectory(parseModerationDirectoryParams({}));
    expect(result).toEqual({ ok: false, source: "message", error });
  });
});
