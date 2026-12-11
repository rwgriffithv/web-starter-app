import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({ pickImageVariantFile: vi.fn() }));
vi.mock("@/lib/media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "MediaServiceError";
      this.status = status;
    }
  }
  return {
    MediaServiceError,
    MEDIA_READ_TIMEOUT_MS: 3000,
    mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
    getMediaAsset: vi.fn(),
    getMediaReference: vi.fn(),
    getMediaSettings: vi.fn(),
    putMediaReference: vi.fn(),
  };
});
vi.mock("@/lib/media-library", () => ({
  libraryReferenceKey: (assetId: string) => `library:${assetId}`,
}));
vi.mock("@/lib/observability", () => ({
  logOriginRejection: vi.fn(),
  logServerFailure: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { pickImageVariantFile } from "@/lib/backgrounds";
import {
  getMediaAsset,
  getMediaReference,
  getMediaSettings,
  MediaServiceError,
  putMediaReference,
  type MediaMetadata,
  type MediaReferenceResponse,
} from "@/lib/media-client";
import { POST } from "./route";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const mockAdmin = vi.mocked(isAdmin);
const mockAsset = vi.mocked(getMediaAsset);
const mockReference = vi.mocked(getMediaReference);
const mockSettings = vi.mocked(getMediaSettings);
const mockPut = vi.mocked(putMediaReference);
const mockVariant = vi.mocked(pickImageVariantFile);
const mockRevalidate = vi.mocked(revalidatePath);

function request(body: unknown = { assetId: HASH, target: "library" }, headers: Record<string, string> = {}) {
  return new Request("http://localhost/api/admin/media/finalize", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function asset(overrides: Record<string, unknown> = {}): MediaMetadata {
  return {
    id: HASH,
    blobId: "c".repeat(64),
    originalName: "photo.png",
    mime: "image/png",
    ext: "png",
    size: 10,
    width: 100,
    height: 50,
    kind: "image",
    visibility: "private",
    createdAt: "",
    referenced: false,
    referencedAt: null,
    unreferencedAt: null,
    ...overrides,
  } as MediaMetadata;
}

function reference(assetId: string): MediaReferenceResponse {
  return {
    ref: {
      namespace: "web-starter-app",
      key: `library:${HASH}`,
      assetId,
      payload: {},
      createdAt: "",
      updatedAt: "",
    },
    asset: asset({ id: assetId, referenced: true }),
  };
}

describe("POST /api/admin/media/finalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockAsset.mockResolvedValue(asset());
    mockReference.mockRejectedValue(new MediaServiceError(404, "reference_not_found"));
    mockSettings.mockResolvedValue({
      settings: { max_upload_mb: 100, private_url_ttl: 600 },
      definitions: [],
      variants: [{ name: "lg", width: 1920 }],
    });
    mockVariant.mockReturnValue("lg.webp");
    mockPut.mockResolvedValue(reference(HASH));
  });

  it("requires an admin and same-origin request", async () => {
    mockAdmin.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(401);
    mockAdmin.mockResolvedValue(true);
    const response = await POST(request(undefined, { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("rejects invalid asset ids and targets", async () => {
    expect((await POST(request({ assetId: "bad", target: "library" }))).status).toBe(400);
    expect((await POST(request({ assetId: HASH, target: "other" }))).status).toBe(400);
    expect(mockAsset).not.toHaveBeenCalled();
  });

  it("maps a missing asset to 404", async () => {
    mockAsset.mockRejectedValue(new MediaServiceError(404, "not_found"));
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "asset_not_found" });
  });

  it("rejects non-private or non-image/video assets", async () => {
    mockAsset.mockResolvedValue(asset({ visibility: "public" }));
    expect((await POST(request())).status).toBe(422);
    mockAsset.mockResolvedValue(asset({ kind: "document" }));
    expect((await POST(request())).status).toBe(422);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("is idempotent when the target reference already points at the asset", async () => {
    mockReference.mockResolvedValue(reference(HASH));
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, key: `library:${HASH}` });
    expect(mockPut).not.toHaveBeenCalled();
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
  });

  it("refuses to republish an asset referenced elsewhere", async () => {
    mockAsset.mockResolvedValue(asset({ referenced: true }));
    mockReference.mockResolvedValue(reference(OTHER));
    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "asset_already_referenced" });
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("publishes an image with the display variant payload", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mockPut).toHaveBeenCalledWith(
      "web-starter-app",
      `library:${HASH}`,
      HASH,
      { file: "lg.webp", kind: "image", mime: "image/png" },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
  });

  it("publishes a video as the original file", async () => {
    mockAsset.mockResolvedValue(asset({ kind: "video", mime: "video/mp4", ext: "mp4" }));
    await POST(request());
    expect(mockPut).toHaveBeenCalledWith(
      "web-starter-app",
      `library:${HASH}`,
      HASH,
      { file: "original.mp4", kind: "video", mime: "video/mp4" },
    );
    expect(mockSettings).not.toHaveBeenCalled();
  });

  it("fails closed on settings and reference-write errors", async () => {
    mockSettings.mockRejectedValueOnce(new Error("media down"));
    expect((await POST(request())).status).toBe(502);
    mockPut.mockRejectedValueOnce(new Error("media down"));
    expect((await POST(request())).status).toBe(502);
  });

  it("propagates an unreadable target reference as a generic failure", async () => {
    mockReference.mockRejectedValue(new MediaServiceError(503, "unavailable"));
    expect((await POST(request())).status).toBe(502);
  });
});
