import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_MEDIA_MANIFEST_BATCH_IDS } from "@/lib/media-manifest";
import { TEST_ASSET_ID, testVideoManifest } from "@/test/media-fixtures";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/media-client", () => ({
  getMediaManifests: vi.fn(),
  MEDIA_READ_TIMEOUT_MS: 3000,
}));
vi.mock("@/lib/observability", () => ({
  logOriginRejection: vi.fn(),
  logServerFailure: vi.fn(),
}));

import { isAdmin } from "@/lib/auth";
import { getMediaManifests } from "@/lib/media-client";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { POST } from "./route";

const OTHER = "b".repeat(64);
const mockAdmin = vi.mocked(isAdmin);
const mockManifests = vi.mocked(getMediaManifests);
const mockLogOrigin = vi.mocked(logOriginRejection);
const mockLogFailure = vi.mocked(logServerFailure);

function request(
  body: unknown = { assetIds: [TEST_ASSET_ID] },
  headers: Record<string, string> = {},
): Request {
  return new Request("http://localhost/api/admin/media/derivative-status", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("POST /api/admin/media/derivative-status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockManifests.mockResolvedValue([]);
  });

  it("requires an admin and a same-origin request", async () => {
    mockAdmin.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(401);
    expect(mockManifests).not.toHaveBeenCalled();

    mockAdmin.mockResolvedValue(true);
    const crossOrigin = await POST(request(undefined, { origin: "https://evil.example" }));
    expect(crossOrigin.status).toBe(403);
    expect(mockLogOrigin).toHaveBeenCalled();
    expect(mockManifests).not.toHaveBeenCalled();
  });

  it("rejects malformed, empty, oversized, or invalid-id bodies", async () => {
    for (const body of [
      null,
      {},
      { assetIds: [] },
      { assetIds: [TEST_ASSET_ID, "bad"] },
      {
        assetIds: Array.from(
          { length: MAX_MEDIA_MANIFEST_BATCH_IDS + 1 },
          () => TEST_ASSET_ID,
        ),
      },
      { assetIds: "not-an-array" },
    ]) {
      expect((await POST(request(body))).status).toBe(400);
    }
    expect(mockManifests).not.toHaveBeenCalled();
  });

  it("returns deduped manifests/status without URLs or tokens", async () => {
    const manifest = testVideoManifest();
    mockManifests.mockResolvedValue([manifest]);
    const response = await POST(
      request({ assetIds: [TEST_ASSET_ID, TEST_ASSET_ID, OTHER] }),
    );
    expect(response.status).toBe(200);
    expect(mockManifests).toHaveBeenCalledWith([TEST_ASSET_ID, OTHER], {
      timeoutMs: 3000,
    });
    expect(await response.json()).toEqual({ items: [manifest] });
  });

  it("maps media service failures to 502 and logs", async () => {
    mockManifests.mockRejectedValue(new Error("media down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await POST(request());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "media_service_unavailable" });
    expect(mockLogFailure).toHaveBeenCalled();
    warn.mockRestore();
  });
});
