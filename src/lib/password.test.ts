import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

describe("password", () => {
  it("hashPassword produces salt:hash format", () => {
    const hashed = hashPassword("test-password");
    expect(typeof hashed).toBe("string");
    expect(hashed).toContain(":");
    const parts = hashed.split(":");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBeTruthy();
    expect(parts[1]).toBeTruthy();
  });

  it("verifyPassword returns true for correct password", () => {
    const hashed = hashPassword("correct-password");
    expect(verifyPassword("correct-password", hashed)).toBe(true);
  });

  it("verifyPassword returns false for incorrect password", () => {
    const hashed = hashPassword("real-password");
    expect(verifyPassword("wrong-password", hashed)).toBe(false);
  });

  it("verifyPassword returns false for a malformed stored hash", () => {
    expect(verifyPassword("x", "no-colon")).toBe(false);
    expect(verifyPassword("x", "salt:short")).toBe(false);
  });
});
