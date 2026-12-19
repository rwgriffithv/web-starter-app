import { describe, expect, it, vi } from "vitest";
import type { IdentityUser } from "./auth-client";
import {
  RECIPIENT_RESOLUTION_CONCURRENCY,
  RECIPIENT_RESOLUTION_DEADLINE_MS,
  isMessageEligibleUser,
  normalizeMessageUsername,
  resolveMessageRecipientUsernames,
  usernameMatches,
} from "./message-recipients";

function identity(overrides: Partial<IdentityUser> = {}): IdentityUser {
  return {
    sub: "sub-1",
    username: "alice.smith",
    name: "Alice",
    bannedUntil: null,
    banReason: null,
    isActive: true,
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    ...overrides,
  };
}

describe("normalizeMessageUsername", () => {
  it("trims and accepts the auth username grammar", () => {
    expect(normalizeMessageUsername("  alice.smith  ")).toBe("alice.smith");
    expect(normalizeMessageUsername("a_b-c+d@e.f")).toBe("a_b-c+d@e.f");
    expect(normalizeMessageUsername("abc")).toBe("abc");
  });

  it("rejects empty, short, long, whitespace, and non-grammar usernames", () => {
    expect(normalizeMessageUsername("")).toBeNull();
    expect(normalizeMessageUsername("   ")).toBeNull();
    expect(normalizeMessageUsername("ab")).toBeNull();
    expect(normalizeMessageUsername("a".repeat(255))).toBeNull();
    expect(normalizeMessageUsername("alice smith")).toBeNull();
    expect(normalizeMessageUsername("alice\nsmith")).toBeNull();
    expect(normalizeMessageUsername("alice/smith")).toBeNull();
    expect(normalizeMessageUsername("álice")).toBeNull();
  });
});

describe("usernameMatches", () => {
  it("compares the full username case-insensitively, never a substring", () => {
    expect(usernameMatches({ username: "Alice.Smith" }, "alice.smith")).toBe(true);
    expect(usernameMatches({ username: "alice.smith" }, "ALICE.SMITH")).toBe(true);
    expect(usernameMatches({ username: "alice.smith2" }, "alice.smith")).toBe(false);
    expect(usernameMatches({ username: "alice" }, "alice.smith")).toBe(false);
  });
});

describe("isMessageEligibleUser", () => {
  it("accepts active, unbanned, non-deleted identities", () => {
    expect(isMessageEligibleUser(identity(), 1_000)).toBe(true);
  });

  it("rejects inactive, currently banned, and deleted identities", () => {
    expect(isMessageEligibleUser(identity({ isActive: false }), 1_000)).toBe(false);
    expect(isMessageEligibleUser(identity({ bannedUntil: 1_001 }), 1_000)).toBe(false);
    expect(isMessageEligibleUser(identity({ deletedAt: "2026-12-01T00:00:00Z" }), 1_000)).toBe(false);
  });

  it("allows a ban whose expiry has passed and delegates to isUsableIdentity", () => {
    expect(isMessageEligibleUser(identity({ bannedUntil: 1_000 }), 1_000)).toBe(true);
    expect(isMessageEligibleUser(identity({ bannedUntil: 999 }), 1_000)).toBe(true);
  });
});


describe("resolveMessageRecipientUsernames", () => {
  const lookupOf =
    (users: Record<string, IdentityUser | null>, errorFor: string[] = []) =>
    vi.fn(async (username: string) => {
      if (errorFor.includes(username)) throw new Error("lookup failed");
      return users[username.trim().toLowerCase()] ?? null;
    });

  it("normalizes, rejects malformed input, and deduplicates case-insensitively", async () => {
    const lookup = lookupOf({ "alice.user": identity({ sub: "sub-a", username: "alice.user" }) });
    const result = await resolveMessageRecipientUsernames(
      ["  Alice.User  ", "alice.user", "bad name", "ab", "bob.user"],
      { lookup },
    );
    expect(result.resolved).toEqual([
      { authSub: "sub-a", username: "alice.user", displayName: "Alice" },
    ]);
    expect(result.rejected).toEqual(["alice.user", "bad name", "ab", "bob.user"]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("requires an exact case-insensitive match, non-deleted eligible accounts, and dedupes auth subs", async () => {
    const lookup = lookupOf({
      "alice.user": identity({ sub: "sub-a", username: "alice", name: "Alice" }),
      "bob.user": identity({ sub: "sub-a", username: "bob.user", name: "Bob" }),
      "banned.user": identity({ sub: "sub-banned", bannedUntil: 4_000_000_000 }),
      "deleted.user": identity({ sub: "sub-deleted", deletedAt: "2026-01-01T00:00:00Z" }),
      "inactive.user": identity({ sub: "sub-inactive", isActive: false }),
    });
    const result = await resolveMessageRecipientUsernames(
      ["alice.user", "bob.user", "banned.user", "deleted.user", "inactive.user"],
      { lookup },
    );
    expect(result.resolved.map((item) => item.authSub)).toEqual(["sub-a"]);
    expect(result.resolved[0]).toMatchObject({ username: "bob.user", displayName: "Bob" });
    expect(result.rejected).toEqual(
      expect.arrayContaining([
        "alice.user",
        "banned.user",
        "deleted.user",
        "inactive.user",
      ]),
    );
  });

  it("allows the viewer's own ineligible account only when allowSelfSub matches", async () => {
    const lookup = lookupOf({
      "self.user": identity({ sub: "sub-self", username: "self.user", isActive: false }),
    });
    expect(
      (await resolveMessageRecipientUsernames(["self.user"], { lookup })).resolved,
    ).toEqual([]);
    const allowed = await resolveMessageRecipientUsernames(["self.user"], {
      lookup,
      allowSelfSub: "sub-self",
    });
    expect(allowed.resolved).toEqual([
      { authSub: "sub-self", username: "self.user", displayName: "Alice" },
    ]);
    const removal = await resolveMessageRecipientUsernames(["self.user"], {
      lookup,
      requireEligible: false,
    });
    expect(removal.resolved).toHaveLength(1);
  });

  it("falls back to tombstone lookup for ineligible removal resolution only", async () => {
    const lookup = lookupOf({});
    const lookupDeleted = vi.fn(async (username: string) =>
      username === "gone.user"
        ? identity({
            sub: "sub-gone",
            username: "gone.user",
            deletedAt: "2026-01-01T00:00:00Z",
          })
        : null,
    );

    const ineligiblePresenter = await resolveMessageRecipientUsernames(
      ["gone.user"],
      { lookup, lookupDeleted },
    );
    expect(ineligiblePresenter.resolved).toEqual([]);
    expect(ineligiblePresenter.rejected).toEqual(["gone.user"]);
    expect(lookupDeleted).not.toHaveBeenCalled();

    const removal = await resolveMessageRecipientUsernames(["gone.user"], {
      lookup,
      lookupDeleted,
      requireEligible: false,
    });
    expect(removal.resolved).toEqual([
      { authSub: "sub-gone", username: "gone.user", displayName: "Alice" },
    ]);
    expect(removal.rejected).toEqual([]);
    expect(lookupDeleted).toHaveBeenCalledWith("gone.user", expect.any(Object));
  });

  it("falls back to a safe display name and rejects lookup exceptions", async () => {
    const lookup = lookupOf(
      {
        "empty.name": identity({ sub: "sub-empty", username: "empty.name", name: "   " }),
      },
      ["boom.user"],
    );
    const result = await resolveMessageRecipientUsernames(
      ["empty.name", "boom.user", "null.user"],
      { lookup },
    );
    expect(result.resolved).toEqual([
      { authSub: "sub-empty", username: "empty.name", displayName: "App user" },
    ]);
    expect(result.rejected).toEqual(["boom.user", "null.user"]);
  });

  it("bounds concurrency and rejects entries skipped after the deadline", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const lookup = vi.fn(async (username: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return identity({ sub: `sub-${username}`, username });
    });
    const usernames = Array.from({ length: 24 }, (_, index) => `user${index}.name`);
    const result = await resolveMessageRecipientUsernames(usernames, { lookup });
    expect(result.resolved).toHaveLength(24);
    expect(maxInFlight).toBeLessThanOrEqual(RECIPIENT_RESOLUTION_CONCURRENCY);
    expect(RECIPIENT_RESOLUTION_DEADLINE_MS).toBe(3_000);

    const slow = vi.fn(
      (username: string) =>
        new Promise<IdentityUser>((resolve) =>
          setTimeout(() => resolve(identity({ sub: `sub-${username}`, username })), 50),
        ),
    );
    const started = Date.now();
    const timed = await resolveMessageRecipientUsernames(
      ["one.user", "two.user", "three.user"],
      { lookup: slow, deadlineMs: 10, concurrency: 1 },
    );
    expect(Date.now() - started).toBeLessThan(45 * 3);
    expect(timed.resolved.length).toBeLessThanOrEqual(1);
    expect(timed.resolved.length + timed.rejected.length).toBeGreaterThanOrEqual(3);
  });
});
