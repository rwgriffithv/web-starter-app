import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/db", () => ({ getUserByUsername: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  createSession: vi.fn(),
  destroySession: vi.fn(),
  SESSION_TTL_SECONDS: 100,
}));
vi.mock("@/lib/password", () => ({ verifyPassword: vi.fn() }));

import { getUserByUsername } from "@/lib/db";
import { verifyPassword } from "@/lib/password";
import { login } from "./actions";

const mockGetUserByUsername = vi.mocked(getUserByUsername);
const mockVerifyPassword = vi.mocked(verifyPassword);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("login action", () => {
  it("rejects missing fields before touching the database", async () => {
    expect(await login(null, formData({ username: "admin" }))).toEqual({
      error: "Invalid username or password.",
    });
    expect(await login(null, formData({ password: "secret" }))).toEqual({
      error: "Invalid username or password.",
    });
    expect(mockGetUserByUsername).not.toHaveBeenCalled();
    expect(mockVerifyPassword).not.toHaveBeenCalled();
  });
});
