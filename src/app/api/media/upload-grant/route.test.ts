import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppUser } from "@/lib/auth";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/media-client", () => ({ createUploadGrant: vi.fn() }));
vi.mock("@/lib/upload-limits", () => ({ checkUploadGrantLimit: vi.fn() }));

import { getCurrentUser } from "@/lib/auth";
import { createUploadGrant } from "@/lib/media-client";
import { checkUploadGrantLimit } from "@/lib/upload-limits";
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

const mockGetCurrentUser = vi.mocked(getCurrentUser);
const mockCreateUploadGrant = vi.mocked(createUploadGrant);
const mockCheckUploadGrantLimit = vi.mocked(checkUploadGrantLimit);

function request(body: unknown = {}): Request {
  return new Request("http://localhost/api/media/upload-grant", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/media/upload-grant", () => {
  it("requires a session", async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  });

  it("refuses a signed-in guest", async () => {
    mockGetCurrentUser.mockResolvedValue({ ...user, role: "guest" });
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
    expect(mockCheckUploadGrantLimit).not.toHaveBeenCalled();
    expect(mockCreateUploadGrant).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin browser request", async () => {
    mockGetCurrentUser.mockResolvedValue(user);
    const response = await POST(
      new Request("http://localhost/api/media/upload-grant", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockCheckUploadGrantLimit).not.toHaveBeenCalled();
    expect(mockCreateUploadGrant).not.toHaveBeenCalled();
  });

  it("returns 429 with Retry-After when the per-user limit is hit", async () => {
    mockGetCurrentUser.mockResolvedValue(user);
    mockCheckUploadGrantLimit.mockReturnValue({
      allowed: false,
      limit: 1,
      remaining: 0,
      retryAfterSeconds: 7,
    });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(mockCreateUploadGrant).not.toHaveBeenCalled();
  });

  it("mints a grant for an allowed user", async () => {
    mockGetCurrentUser.mockResolvedValue(user);
    mockCheckUploadGrantLimit.mockReturnValue({
      allowed: true,
      limit: 10,
      remaining: 9,
      retryAfterSeconds: 0,
    });
    const grant = { token: "t", maxBytes: 10, exp: 1, uploadUrl: "/media/uploads" };
    mockCreateUploadGrant.mockResolvedValue(grant);
    const response = await POST(request({ maxBytes: 10 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(grant);
    expect(mockCreateUploadGrant).toHaveBeenCalledWith(10, undefined);
  });

  it("returns 502 when the media service fails", async () => {
    mockGetCurrentUser.mockResolvedValue(user);
    mockCheckUploadGrantLimit.mockReturnValue({
      allowed: true,
      limit: 10,
      remaining: 9,
      retryAfterSeconds: 0,
    });
    mockCreateUploadGrant.mockRejectedValue(new Error("media down"));
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upload_grant_failed" });
  });
});
