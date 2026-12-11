import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./media-client", () => {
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
    deleteMediaReference: vi.fn(),
    getMediaReference: vi.fn(),
    MEDIA_READ_TIMEOUT_MS: 3000,
    MediaServiceError,
    mediaReferenceNamespace: vi.fn(),
    publicMediaUrl: vi.fn((mediaId: string, file: string) => `/media/public/${mediaId}/${file}`),
    putMediaReference: vi.fn(),
    signMediaUrl: vi.fn(),
  };
});

import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  getBackground,
  parseBackgroundPayload,
  pickImageVariantFile,
  privateBackgroundUrls,
  publicPosterUrl,
  setBackground,
} from "./backgrounds";
import {
  deleteMediaReference,
  getMediaReference,
  MediaServiceError,
  mediaReferenceNamespace,
  putMediaReference,
  signMediaUrl,
} from "./media-client";

const mockDeleteReference = vi.mocked(deleteMediaReference);
const mockGetReference = vi.mocked(getMediaReference);
const mockNamespace = vi.mocked(mediaReferenceNamespace);
const mockPutReference = vi.mocked(putMediaReference);
const mockSignMediaUrl = vi.mocked(signMediaUrl);

const HASH = "c".repeat(64);

function referenceResponse(payload: unknown, assetId = HASH) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: HOME_BACKGROUND_KEY,
      assetId,
      payload,
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: assetId,
      blobId: "b".repeat(64),
      originalName: "lg.webp",
      mime: "image/png",
      ext: "png",
      size: 3,
      width: 1,
      height: 1,
      kind: "image" as const,
      visibility: "public" as const,
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

describe("parseBackgroundPayload", () => {
  it("parses the app-owned payload", () => {
    expect(parseBackgroundPayload({ file: "lg.webp", kind: "image", mime: "image/png" })).toEqual({
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
  });

  it("rejects invalid kinds and malformed values", () => {
    expect(parseBackgroundPayload(null)).toBeNull();
    expect(parseBackgroundPayload([])).toBeNull();
    expect(parseBackgroundPayload("not-json")).toBeNull();
    expect(parseBackgroundPayload({ file: "", kind: "image", mime: "image/png" })).toBeNull();
    expect(parseBackgroundPayload({ file: "lg.webp", kind: "audio", mime: "audio/mpeg" })).toBeNull();
  });
});

describe("getBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("reads the reference and returns the payload plus asset id", async () => {
    mockGetReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toEqual({
      mediaId: HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
    expect(mockGetReference).toHaveBeenCalledWith("web-starter-app", HOME_BACKGROUND_KEY, {
      timeoutMs: 3000,
    });
  });

  it("returns null on a missing reference or service error", async () => {
    mockGetReference.mockRejectedValue(new Error("media down"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
  });

  it("returns null when the read exceeds its budget", async () => {
    mockGetReference.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
  });

  it("does not log a missing reference", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetReference.mockRejectedValue(new MediaServiceError(404, "not_found"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs malformed asset ids or payloads", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetReference.mockResolvedValue(referenceResponse({ file: "lg.webp" }));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    mockGetReference.mockResolvedValue(referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }, "not-a-hash"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("background reference"));
    warn.mockRestore();
  });
});

describe("setBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("writes an atomic reference with the display payload", async () => {
    mockPutReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await setBackground(HOME_BACKGROUND_KEY, {
      mediaId: HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
    expect(mockPutReference).toHaveBeenCalledWith(
      "web-starter-app",
      HOME_BACKGROUND_KEY,
      HASH,
      { file: "lg.webp", kind: "image", mime: "image/png" },
    );
  });

  it("removes the reference instead of soft-deleting an asset", async () => {
    mockDeleteReference.mockResolvedValue({ success: true });
    await setBackground(ADMIN_BACKGROUND_KEY, null);
    expect(mockDeleteReference).toHaveBeenCalledWith("web-starter-app", ADMIN_BACKGROUND_KEY);
    expect(mockPutReference).not.toHaveBeenCalled();
  });

  it("propagates reference write failures to the caller", async () => {
    mockPutReference.mockRejectedValue(new Error("media down"));
    await expect(
      setBackground(HOME_BACKGROUND_KEY, {
        mediaId: HASH,
        file: "lg.webp",
        kind: "image",
        mime: "image/png",
      }),
    ).rejects.toThrow("media down");
  });

  it("treats a timed-out reference write as success when the read matches", async () => {
    mockPutReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await expect(
      setBackground(HOME_BACKGROUND_KEY, {
        mediaId: HASH,
        file: "lg.webp",
        kind: "image",
        mime: "image/png",
      }),
    ).resolves.toBeUndefined();
  });

  it("rethrows a timed-out reference write when the read does not match", async () => {
    mockPutReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockResolvedValue(
      referenceResponse({ file: "other.webp", kind: "image", mime: "image/png" }),
    );
    await expect(
      setBackground(HOME_BACKGROUND_KEY, {
        mediaId: HASH,
        file: "lg.webp",
        kind: "image",
        mime: "image/png",
      }),
    ).rejects.toBeInstanceOf(MediaServiceError);
  });

  it("treats a timed-out reference delete as success when the reference is absent", async () => {
    mockDeleteReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockRejectedValue(new MediaServiceError(404, "not_found"));
    await expect(setBackground(ADMIN_BACKGROUND_KEY, null)).resolves.toBeUndefined();
  });

  it("rethrows a timed-out reference delete when the reference is still present", async () => {
    mockDeleteReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockResolvedValue(
      referenceResponse({ file: "lg.webp", kind: "image", mime: "image/png" }),
    );
    await expect(setBackground(ADMIN_BACKGROUND_KEY, null)).rejects.toBeInstanceOf(
      MediaServiceError,
    );
  });
});

describe("pickImageVariantFile", () => {
  it("picks the largest variant at or below the display width", () => {
    expect(
      pickImageVariantFile([
        { name: "thumb", width: 256 },
        { name: "lg", width: 1920 },
        { name: "md", width: 1280 },
      ]),
    ).toBe("lg.webp");
    expect(pickImageVariantFile([{ name: "sm", width: 640 }])).toBe("sm.webp");
    expect(pickImageVariantFile([])).toBeNull();
  });
});

describe("publicPosterUrl", () => {
  it("returns the stable poster URL for videos only", () => {
    expect(
      publicPosterUrl({ mediaId: HASH, file: "original.mp4", kind: "video", mime: "video/mp4" }),
    ).toBe(`/media/public/${HASH}/poster.webp`);
    expect(
      publicPosterUrl({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" }),
    ).toBeNull();
    expect(publicPosterUrl(null)).toBeNull();
  });
});

describe("privateBackgroundUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("signs the image by media id without a poster", async () => {
    mockSignMediaUrl.mockResolvedValue({ url: "/media/private/signed", exp: 1, ttl: 600 });
    await expect(
      privateBackgroundUrls({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" }),
    ).resolves.toEqual({ url: "/media/private/signed", posterUrl: null });
    expect(mockSignMediaUrl).toHaveBeenCalledTimes(1);
    expect(mockSignMediaUrl).toHaveBeenCalledWith(HASH, "lg.webp", undefined, {
      timeoutMs: 3000,
    });
  });

  it("signs a video and its poster independently", async () => {
    mockSignMediaUrl.mockImplementation(async (_mediaId, file) => ({
      url: `/media/private/${file}`,
      exp: 1,
      ttl: 600,
    }));
    await expect(
      privateBackgroundUrls({
        mediaId: HASH,
        file: "original.mp4",
        kind: "video",
        mime: "video/mp4",
      }),
    ).resolves.toEqual({
      url: "/media/private/original.mp4",
      posterUrl: "/media/private/poster.webp",
    });
    expect(mockSignMediaUrl).toHaveBeenCalledWith(HASH, "original.mp4", undefined, {
      timeoutMs: 3000,
    });
    expect(mockSignMediaUrl).toHaveBeenCalledWith(HASH, "poster.webp", undefined, {
      timeoutMs: 3000,
    });
  });

  it("keeps the video when only the poster signing fails", async () => {
    mockSignMediaUrl.mockImplementation(async (_mediaId, file) => {
      if (file === "poster.webp") throw new Error("poster missing");
      return { url: "/media/private/video", exp: 1, ttl: 600 };
    });
    await expect(
      privateBackgroundUrls({
        mediaId: HASH,
        file: "original.mp4",
        kind: "video",
        mime: "video/mp4",
      }),
    ).resolves.toEqual({ url: "/media/private/video", posterUrl: null });
  });

  it("returns nulls when there is no background or signing fails", async () => {
    await expect(privateBackgroundUrls(null)).resolves.toEqual({ url: null, posterUrl: null });
    mockSignMediaUrl.mockRejectedValue(new Error("media down"));
    await expect(
      privateBackgroundUrls({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" }),
    ).resolves.toEqual({ url: null, posterUrl: null });
  });
});
