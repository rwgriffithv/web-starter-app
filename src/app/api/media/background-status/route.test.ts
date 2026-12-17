import { beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_ASSET_ID, testVideoManifest } from "@/test/media-fixtures";

vi.mock("@/lib/backgrounds", () => ({
  getHomeBackgroundStatus: vi.fn(),
}));

import { getHomeBackgroundStatus } from "@/lib/backgrounds";
import { GET } from "./route";

const mockStatus = vi.mocked(getHomeBackgroundStatus);

function request(query = `?assetId=${TEST_ASSET_ID}`): Request {
  return new Request(`http://localhost/api/media/background-status${query}`);
}

describe("GET /api/media/background-status", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects a missing or malformed asset id", async () => {
    expect((await GET(request(""))).status).toBe(400);
    expect((await GET(request("?assetId=bad"))).status).toBe(400);
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("returns 404 when the asset is not the current public home background", async () => {
    mockStatus.mockResolvedValue(null);
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  it("returns the current background video manifest/status", async () => {
    const manifest = testVideoManifest();
    mockStatus.mockResolvedValue(manifest);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mockStatus).toHaveBeenCalledWith(TEST_ASSET_ID);
    expect(await response.json()).toEqual({ items: [manifest] });
  });
});
