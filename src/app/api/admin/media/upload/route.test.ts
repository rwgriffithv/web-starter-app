import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  pickImageVariantFile: vi.fn(),
  setBackground: vi.fn(),
}));
vi.mock("@/lib/media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    readonly body: string;
    readonly timedOut: boolean;
    constructor(status: number, body: string, options: { timedOut?: boolean } = {}) {
      super(`Media service request failed (${status}): ${body}`);
      this.name = "MediaServiceError";
      this.status = status;
      this.body = body;
      this.timedOut = options.timedOut ?? false;
    }
  }
  return {
    MediaServiceError,
    deleteMedia: vi.fn(),
    getMediaSettings: vi.fn(),
    mediaUploadTimeoutMs: vi.fn(() => 600_000),
    uploadMedia: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { HOME_BACKGROUND_KEY, pickImageVariantFile, setBackground } from "@/lib/backgrounds";
import { MediaServiceError, deleteMedia, getMediaSettings, uploadMedia } from "@/lib/media-client";
import { POST } from "./route";

const mockIsAdmin = vi.mocked(isAdmin);
const mockPickVariant = vi.mocked(pickImageVariantFile);
const mockSetBackground = vi.mocked(setBackground);
const mockDeleteMedia = vi.mocked(deleteMedia);
const mockGetMediaSettings = vi.mocked(getMediaSettings);
const mockUploadMedia = vi.mocked(uploadMedia);

function uploadRequest(target = "home", contentType = "image/png"): Request {
  return new Request(
    `http://localhost/api/admin/media/upload?target=${target}&filename=x.png`,
    {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array([1, 2, 3]),
    },
  );
}

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    id: "h".repeat(64),
    blobId: "b".repeat(64),
    originalName: "x.png",
    mime: "image/png",
    ext: "png",
    size: 3,
    width: 1,
    height: 1,
    kind: "image" as const,
    visibility: "public" as const,
    createdAt: "",
    referenced: false,
    referencedAt: null,
    unreferencedAt: "",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockGetMediaSettings.mockResolvedValue({ settings: {}, definitions: [], variants: [] });
  mockPickVariant.mockReturnValue("lg.webp");
});

describe("POST /api/admin/media/upload", () => {
  it("requires an admin", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect((await POST(uploadRequest())).status).toBe(401);
  });

  it("rejects a cross-origin browser upload", async () => {
    const request = new Request(
      "http://localhost/api/admin/media/upload?target=home",
      {
        method: "POST",
        headers: { "content-type": "image/png", origin: "https://evil.example" },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockUploadMedia).not.toHaveBeenCalled();
  });

  it("validates the target and content type", async () => {
    expect((await POST(uploadRequest("other"))).status).toBe(400);
    expect((await POST(uploadRequest("home", "application/pdf"))).status).toBe(415);
  });

  it("rejects GIFs before uploading and names better formats", async () => {
    const response = await POST(uploadRequest("home", "image/gif"));
    expect(response.status).toBe(415);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("GIF is not supported");
    expect(body.error).toContain("WebP");
    expect(mockUploadMedia).not.toHaveBeenCalled();
  });

  it("removes media that sniffs to GIF despite a different declared type", async () => {
    mockUploadMedia.mockResolvedValue(metadata({ mime: "image/gif", ext: "gif" }));
    mockDeleteMedia.mockResolvedValue({ success: true, purged: false });
    const response = await POST(uploadRequest("home", "image/png"));
    expect(response.status).toBe(415);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("GIF is not supported"),
    });
    expect(mockDeleteMedia).toHaveBeenCalledWith("h".repeat(64));
    expect(mockSetBackground).not.toHaveBeenCalled();
  });

  it("preserves a non-Latin filename from the query", async () => {
    mockUploadMedia.mockResolvedValue(metadata({ originalName: "测试.png" }));
    const request = new Request(
      `http://localhost/api/admin/media/upload?target=home&filename=${encodeURIComponent("测试.png")}`,
      {
        method: "POST",
        headers: { "content-type": "image/png" },
        body: new Uint8Array([1, 2, 3]),
      },
    );
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(mockUploadMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ filename: "测试.png" }),
    );
  });

  it("stores a public image background with a configured variant", async () => {
    mockUploadMedia.mockResolvedValue(metadata());
    const response = await POST(uploadRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mediaId: "h".repeat(64) });
    expect(mockUploadMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ visibility: "public", allowedKinds: ["image", "video"] }),
    );
    expect(mockSetBackground).toHaveBeenCalledWith(HOME_BACKGROUND_KEY, {
      mediaId: "h".repeat(64),
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
  });

  it("falls back to the original when no variants are configured", async () => {
    mockPickVariant.mockReturnValue(null);
    mockUploadMedia.mockResolvedValue(metadata());
    const response = await POST(uploadRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ file: "original.png" });
  });

  it("stores a private video background as the original", async () => {
    mockUploadMedia.mockResolvedValue(
      metadata({ kind: "video", mime: "video/mp4", ext: "mp4", visibility: "private" }),
    );
    const response = await POST(uploadRequest("admin", "video/mp4"));
    expect(response.status).toBe(200);
    expect(mockUploadMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ visibility: "private" }),
    );
    expect(await response.json()).toMatchObject({ file: "original.mp4", kind: "video" });
  });

  it("removes media that sniffs to a disallowed kind", async () => {
    mockUploadMedia.mockResolvedValue(metadata({ kind: "document", mime: "application/pdf" }));
    mockDeleteMedia.mockResolvedValue({ success: true, purged: false });
    const response = await POST(uploadRequest());
    expect(response.status).toBe(415);
    expect(mockDeleteMedia).toHaveBeenCalledWith("h".repeat(64));
    expect(mockSetBackground).not.toHaveBeenCalled();
  });

  it("removes the new asset when the reference write fails", async () => {
    mockUploadMedia.mockResolvedValue(metadata());
    mockSetBackground.mockRejectedValue(new Error("media down"));
    mockDeleteMedia.mockResolvedValue({ success: true, purged: true });
    const response = await POST(uploadRequest());
    expect(response.status).toBe(502);
    expect(mockDeleteMedia).toHaveBeenCalledWith("h".repeat(64));
  });

  it("returns 502 when the media service fails", async () => {
    mockUploadMedia.mockRejectedValue(new Error("media down"));
    const response = await POST(uploadRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "upload_failed" });
  });

  it("reports an unavailable media service without claiming a timeout", async () => {
    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(0, "media service unavailable"),
    );
    const response = await POST(uploadRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "The media service is unavailable. Try again shortly.",
    });
  });

  it("marks a timed-out upload as possibly completed", async () => {
    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    const response = await POST(uploadRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error:
        "The media service did not respond in time. The upload may have completed; refresh to check.",
    });
  });

  it("propagates media service 4xx responses as validation errors", async () => {
    mockUploadMedia.mockRejectedValue(new MediaServiceError(415, '{"error":"unsupported_media_type"}'));
    const response = await POST(uploadRequest("home", "image/svg+xml"));
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "Unsupported image or video type." });
  });

  it("explains a video that the media server could not decode", async () => {
    mockUploadMedia.mockRejectedValue(new MediaServiceError(422, '{"error":"video_decode_failed"}'));
    const response = await POST(uploadRequest("home", "video/mp4"));
    expect(response.status).toBe(422);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("video could not be processed"),
    });
  });

  it("keeps the image-specific 422 message", async () => {
    mockUploadMedia.mockRejectedValue(new MediaServiceError(422, '{"error":"image_too_large"}'));
    const response = await POST(uploadRequest("home", "image/png"));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "The image dimensions are too large." });
  });

  it("reports an unavailable media pipeline", async () => {
    mockUploadMedia.mockRejectedValue(new MediaServiceError(503, '{"error":"video_pipeline_unavailable"}'));
    const response = await POST(uploadRequest("home", "video/mp4"));
    // Upstream 5xx responses surface as a gateway failure, like any other
    // media-service outage.
    expect(response.status).toBe(502);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("Media processing is unavailable"),
    });
  });
});
