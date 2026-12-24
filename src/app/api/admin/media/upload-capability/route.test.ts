import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUser } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  AuthServiceError: class AuthServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "AuthServiceError";
      this.status = status;
    }
  },
}));
vi.mock("@/lib/media-capabilities", () => ({
  mintMediaUploadCapability: vi.fn(),
  MediaCapabilityError: class MediaCapabilityError extends Error {},
}));
vi.mock("@/lib/media-client", () => ({ getMediaSettings: vi.fn() }));
vi.mock("@/lib/upload-limits", () => ({ checkUploadCapabilityLimit: vi.fn() }));
vi.mock("@/lib/observability", () => ({
  logOriginRejection: vi.fn(),
  logServerFailure: vi.fn(),
}));

import { AuthServiceError } from "@/lib/auth-client";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { mintMediaUploadCapability } from "@/lib/media-capabilities";
import { getMediaSettings } from "@/lib/media-client";
import { checkUploadCapabilityLimit } from "@/lib/upload-limits";
import { POST } from "./route";

const user: AppUser = {
  sub: "sub-1",
  username: "u",
  name: "U",
  role: "admin",
  createdAt: "",
  bannedUntil: null,
  banReason: null,
};

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockMint = vi.mocked(mintMediaUploadCapability);
const mockSettings = vi.mocked(getMediaSettings);
const mockLimit = vi.mocked(checkUploadCapabilityLimit);

const allowedLimit = {
  allowed: true,
  limit: 10,
  remaining: 9,
  retryAfterSeconds: 0,
};

function request(body: unknown = { visibility: "private" }, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/admin/media/upload-capability", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function settings(overrides: Record<string, number> = {}) {
  return {
    settings: { max_upload_mb: 100, upload_grant_max_ttl: 3600, ...overrides },
    definitions: [],
    variants: [],
  };
}

describe("POST /api/admin/media/upload-capability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser.mockResolvedValue(user);
    mockToken.mockResolvedValue("session-token");
    mockLimit.mockReturnValue(allowedLimit);
    mockSettings.mockResolvedValue(settings());
    mockMint.mockResolvedValue({
      token: "cap-token",
      jti: "jti",
      expiresAt: 123,
      purpose: "media_upload",
      audience: "media",
      sub: "user:1",
    });
  });

  it("requires a session and the admin role", async () => {
    mockUser.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    mockUser.mockResolvedValue({ ...user, role: "guest" });
    expect((await POST(request())).status).toBe(401);
    expect(mockLimit).not.toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin request", async () => {
    const response = await POST(request(undefined, { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("returns 429 when the per-user limit is hit", async () => {
    mockLimit.mockReturnValue({
      allowed: false,
      limit: 1,
      remaining: 0,
      retryAfterSeconds: 7,
    });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("rejects a body without a valid visibility", async () => {
    expect((await POST(request({ maxBytes: 10 }))).status).toBe(400);
    expect((await POST(request({ visibility: "secret" }))).status).toBe(400);
    expect((await POST(request({ visibility: "private", maxBytes: 1.5 }))).status).toBe(400);
    expect((await POST(request({ visibility: "private", ttl: 60.5 }))).status).toBe(400);
    expect((await POST(request({ visibility: "private", ttl: "900" }))).status).toBe(400);
    expect((await POST(request({ visibility: "private", kind: "other" }))).status).toBe(400);
    expect(mockSettings).not.toHaveBeenCalled();
  });

  it("fails closed when settings cannot be read or are invalid", async () => {
    mockSettings.mockRejectedValueOnce(new Error("media down"));
    expect((await POST(request())).status).toBe(503);
    mockSettings.mockResolvedValueOnce(settings({ upload_grant_max_ttl: 30 }));
    expect((await POST(request())).status).toBe(503);
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("uses the live byte cap and default TTL when omitted", async () => {
    const response = await POST(request({ visibility: "private", kind: "image" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      token: "cap-token",
      maxBytes: 100 * 1024 * 1024,
      exp: 123,
      uploadUrl: "/media/uploads",
    });
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      {
        maxBytes: 100 * 1024 * 1024,
        visibility: "private",
        kind: "image",
      },
      { ttlSeconds: 900 },
    );
  });

  it("clamps a supplied byte cap and TTL to the live limits", async () => {
    mockSettings.mockResolvedValue(
      settings({ max_upload_mb: 10, upload_grant_max_ttl: 120 }),
    );
    await POST(request({ visibility: "private", maxBytes: 50 * 1024 * 1024, ttl: 3600 }));
    expect(mockMint).toHaveBeenCalledWith(
      "session-token",
      { maxBytes: 10 * 1024 * 1024, visibility: "private" },
      { ttlSeconds: 120 },
    );
  });

  it("returns 401 when the cookie is gone after the user check", async () => {
    mockToken.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(mockMint).not.toHaveBeenCalled();
  });

  it.each([
    [new AuthServiceError(401, "session_expired"), 401, "unauthorized"],
    [new AuthServiceError(429, "rate_limited"), 429, "rate_limited"],
    [new AuthServiceError(0, "auth service unavailable"), 503, "upload_capability_failed"],
    [new AuthServiceError(503, "unavailable"), 503, "upload_capability_failed"],
    [new AuthServiceError(403, "purpose_denied"), 502, "upload_capability_failed"],
  ])("maps mint errors without leaking details (%#)", async (error, status, code) => {
    mockMint.mockRejectedValue(error);
    const response = await POST(request());
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: code });
  });
});
