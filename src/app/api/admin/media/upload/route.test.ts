import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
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
  function mediaServiceErrorCode(error: MediaServiceError): string | null {
    try {
      const parsed: unknown = JSON.parse(error.body);
      if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
        const raw = String((parsed as { error?: unknown }).error ?? "");
        const code = raw.trim().split(/[\s:]/, 1)[0];
        return code && code.length > 0 ? code : null;
      }
    } catch {
      // fall through
    }
    return null;
  }
  return {
    MediaServiceError,
    mediaServiceErrorCode,
    deleteMedia: vi.fn(),
    getMediaSettings: vi.fn(),
    mediaUploadTimeoutMs: vi.fn(() => 600_000),
    uploadMedia: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, HOME_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { MediaServiceError, deleteMedia, getMediaSettings, uploadMedia } from "@/lib/media-client";
import { POST } from "./route";

const HASH = "h".repeat(64);
const mockIsAdmin = vi.mocked(isAdmin);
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
    id: HASH,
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
    unreferencedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockGetMediaSettings.mockResolvedValue({ settings: {}, definitions: [], variants: [] });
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
    expect((await POST(uploadRequest("home", "audio/mpeg"))).status).toBe(415);
  });

  it("rejects GIFs and SVGs before uploading and names better formats", async () => {
    const gif = await POST(uploadRequest("home", "image/gif"));
    expect(gif.status).toBe(415);
    const gifBody = (await gif.json()) as { error: string };
    expect(gifBody.error).toContain("GIF is not supported");
    expect(gifBody.error).toContain("WebP");
    const svg = await POST(uploadRequest("home", "image/svg+xml"));
    expect(svg.status).toBe(415);
    expect(((await svg.json()) as { error: string }).error).toContain("SVG is not supported");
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
    expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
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

  it("stores a public image background with an empty reference payload", async () => {
    mockUploadMedia.mockResolvedValue(metadata());
    const response = await POST(uploadRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ mediaId: HASH });
    expect(mockUploadMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ visibility: "public", allowedKinds: ["image", "video"] }),
    );
    expect(mockSetBackground).toHaveBeenCalledWith(HOME_BACKGROUND_KEY, HASH);
  });

  it("stores a private QuickTime video background without display payload fields", async () => {
    mockUploadMedia.mockResolvedValue(
      metadata({
        kind: "video",
        mime: "video/quicktime",
        ext: "mov",
        visibility: "private",
      }),
    );
    const response = await POST(uploadRequest("admin", "video/quicktime"));
    expect(response.status).toBe(200);
    expect(mockUploadMedia).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ visibility: "private" }),
    );
    expect(mockSetBackground).toHaveBeenCalledWith(ADMIN_BACKGROUND_KEY, HASH);
  });

  it("removes media that sniffs to a disallowed kind", async () => {
    mockUploadMedia.mockResolvedValue(metadata({ kind: "document", mime: "application/pdf" }));
    mockDeleteMedia.mockResolvedValue({ success: true, purged: false });
    const response = await POST(uploadRequest());
    expect(response.status).toBe(415);
    expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
    expect(mockSetBackground).not.toHaveBeenCalled();
  });

  it("removes the new asset when the reference write fails", async () => {
    mockUploadMedia.mockResolvedValue(metadata());
    mockSetBackground.mockRejectedValue(new Error("media down"));
    mockDeleteMedia.mockResolvedValue({ success: true, purged: true });
    const response = await POST(uploadRequest());
    expect(response.status).toBe(502);
    expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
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

  it("propagates media service 4xx responses with typed messages", async () => {
    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(415, '{"error":"unsupported_media_type: image/svg+xml"}'),
    );
    const response = await POST(uploadRequest("home", "image/png"));
    expect(response.status).toBe(415);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("Unsupported media type"),
    });
  });

  it.each([
    ["video_too_long", "longer than the configured duration limit"],
    ["video_too_large", "larger than the configured limit"],
    ["video_hdr_unsupported", "HDR video"],
    ["video_decode_failed", "video could not be processed"],
    ["image_too_large", "image dimensions are too large"],
  ])("maps 422 %s to a specific message", async (code, expected) => {
    mockUploadMedia.mockRejectedValue(new MediaServiceError(422, JSON.stringify({ error: code })));
    const response = await POST(uploadRequest("home", "video/mp4"));
    expect(response.status).toBe(422);
    expect((await response.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining(expected),
    });
  });

  it("reports a full transcode queue and unavailable pipeline", async () => {
    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(503, '{"error":"video_transcode_queue_full"}'),
    );
    const full = await POST(uploadRequest("home", "video/mp4"));
    expect(full.status).toBe(502);
    expect((await full.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("queue is full"),
    });

    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(503, '{"error":"video_pipeline_unavailable"}'),
    );
    const unavailable = await POST(uploadRequest("home", "video/mp4"));
    expect(unavailable.status).toBe(502);
    expect((await unavailable.json()) as { error: string }).toMatchObject({
      error: expect.stringContaining("Media processing is unavailable"),
    });
  });

  it("forwards storage quota failures as 507", async () => {
    mockUploadMedia.mockRejectedValue(
      new MediaServiceError(507, '{"error":"storage_quota_exceeded"}'),
    );
    const response = await POST(uploadRequest("home", "image/png"));
    expect(response.status).toBe(507);
    expect(await response.json()).toEqual({ error: "Media storage is full." });
  });
});
