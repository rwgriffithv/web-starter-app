import { describe, it, expect, beforeAll, vi } from "vitest";
import { createSession } from "./auth";
import type { User } from "./db";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-that-is-at-least-thirty-two-chars!!";
});

describe("auth", () => {
  const mockUser: User = {
    id: 1,
    username: "admin",
    name: "Admin",
    role: "admin",
    password: "",
    createdAt: "2026-01-01",
  };

  it("createSession returns a signed token", () => {
    const token = createSession(mockUser);
    expect(typeof token).toBe("string");
    const parts = token.split(".");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBeTruthy();
    expect(parts[1]).toBeTruthy();
  });

  it("createSession encodes session data in payload", () => {
    const token = createSession(mockUser);
    const payload = token.split(".")[0];
    const decoded = JSON.parse(payload);
    expect(decoded.userId).toBe(1);
    expect(decoded.role).toBeUndefined();
    expect(decoded.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("createSession omits sensitive fields", () => {
    const token = createSession(mockUser);
    const payload = token.split(".")[0];
    const decoded = JSON.parse(payload);
    expect(decoded.username).toBeUndefined();
    expect(decoded.name).toBeUndefined();
  });

  it("createSession works without admin seed credentials", () => {
    vi.stubEnv("ADMIN_USERNAME", "");
    vi.stubEnv("ADMIN_PASSWORD", "");
    const token = createSession(mockUser);
    expect(token.split(".")).toHaveLength(2);
    vi.unstubAllEnvs();
  });
});
