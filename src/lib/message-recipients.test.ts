import { describe, expect, it } from "vitest";
import type { IdentityUser } from "./auth-client";
import {
  isMessageEligibleUser,
  normalizeMessageUsername,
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
