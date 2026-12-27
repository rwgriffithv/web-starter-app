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
    getMediaManifest: vi.fn(),
    getMediaReference: vi.fn(),
    MEDIA_READ_TIMEOUT_MS: 3000,
    MediaServiceError,
    mediaReferenceNamespace: vi.fn(),
    publicMediaUrl: vi.fn((mediaId: string, file: string) => `/media/public/${mediaId}/${file}`),
    putMediaReference: vi.fn(),
  };
});

import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  backgroundDeliveryView,
  getBackground,
  getBackgroundManifest,
  getHomeBackgroundStatus,
  publicBackgroundView,
  setBackground,
} from "./backgrounds";
import {
  deleteMediaReference,
  getMediaManifest,
  getMediaReference,
  MediaServiceError,
  mediaReferenceNamespace,
  putMediaReference,
  type MediaManifest,
} from "./media-client";

const mockDeleteReference = vi.mocked(deleteMediaReference);
const mockGetManifest = vi.mocked(getMediaManifest);
const mockGetReference = vi.mocked(getMediaReference);
const mockNamespace = vi.mocked(mediaReferenceNamespace);
const mockPutReference = vi.mocked(putMediaReference);

const HASH = "c".repeat(64);
const BLOB = "b".repeat(64);

function referenceResponse(assetId = HASH) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: HOME_BACKGROUND_KEY,
      assetId,
      payload: {},
      tags: [],
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: assetId,
      blobId: BLOB,
      originalName: "photo.png",
      mime: "image/png",
      ext: "png",
      size: 3,
      width: 100,
      height: 50,
      kind: "image" as const,
      visibility: "public" as const,
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

function imageManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "photo.png",
    kind: "image",
    mime: "image/png",
    ext: "png",
    size: 100,
    width: 100,
    height: 50,
    durationMs: null,
    image: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [{ file: "sm.avif", width: 100, height: 50, size: null }],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [{ file: "sm.webp", width: 100, height: 50, size: null }],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [{ file: "sm.jpg", width: 100, height: 50, size: null }],
        },
      ],
    },
    ...overrides,
  };
}

function videoManifest(): MediaManifest {
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "clip.mp4",
    kind: "video",
    mime: "video/mp4",
    ext: "mp4",
    size: 100,
    width: 100,
    height: 50,
    durationMs: 1000,
    poster: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [{ file: "poster.avif", width: 100, height: 50, size: 4 }],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [{ file: "poster.webp", width: 100, height: 50, size: 5 }],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [{ file: "poster.jpg", width: 100, height: 50, size: 6 }],
        },
      ],
    },
    video: [
      {
        variant: "av1",
        file: "av1.webm",
        format: "webm",
        mime: "video/webm",
        videoCodec: "av1",
        audioCodec: "opus",
        width: null,
        height: null,
        durationMs: null,
        size: null,
        status: "pending",
      },
      {
        variant: "h264",
        file: "h264.mp4",
        format: "mp4",
        mime: "video/mp4",
        videoCodec: "h264",
        audioCodec: "aac",
        width: 100,
        height: 50,
        durationMs: 1000,
        size: 20,
        status: "ready",
      },
    ],
  };
}

describe("getBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("reads the reference and returns only the asset id", async () => {
    mockGetReference.mockResolvedValue(referenceResponse());
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toEqual({ mediaId: HASH });
    expect(mockGetReference).toHaveBeenCalledWith("web-starter-app", HOME_BACKGROUND_KEY, {
      timeoutMs: 3000,
    });
  });

  it("returns null on a missing reference or service error", async () => {
    mockGetReference.mockRejectedValue(new Error("media down"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
  });

  it("does not log a missing reference", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetReference.mockRejectedValue(new MediaServiceError(404, "not_found"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("logs malformed asset ids", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetReference.mockResolvedValue(referenceResponse("not-a-hash"));
    await expect(getBackground(HOME_BACKGROUND_KEY)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("background reference"));
    warn.mockRestore();
  });
});

describe("getBackgroundManifest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null without a background and fetches otherwise", async () => {
    await expect(getBackgroundManifest(null)).resolves.toBeNull();
    expect(mockGetManifest).not.toHaveBeenCalled();
    const manifest = imageManifest();
    mockGetManifest.mockResolvedValue(manifest);
    await expect(getBackgroundManifest({ mediaId: HASH })).resolves.toEqual(manifest);
    expect(mockGetManifest).toHaveBeenCalledWith(HASH, { timeoutMs: 3000 });
  });

  it("fails closed on non-background kinds and read errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetManifest.mockResolvedValueOnce({
      ...imageManifest(),
      kind: "audio",
      image: undefined,
      audio: [],
    } as unknown as MediaManifest);
    await expect(getBackgroundManifest({ mediaId: HASH })).resolves.toBeNull();
    mockGetManifest.mockRejectedValueOnce(new Error("media down"));
    await expect(getBackgroundManifest({ mediaId: HASH })).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("getHomeBackgroundStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("returns the video manifest for the current public home background", async () => {
    const manifest = videoManifest();
    mockGetReference.mockResolvedValue(referenceResponse(HASH));
    mockGetManifest.mockResolvedValue(manifest);
    await expect(getHomeBackgroundStatus(HASH)).resolves.toEqual(manifest);
    expect(mockGetReference).toHaveBeenCalledWith("web-starter-app", HOME_BACKGROUND_KEY, {
      timeoutMs: 3000,
    });
    expect(mockGetManifest).toHaveBeenCalledWith(HASH, { timeoutMs: 3000 });
  });

  it("returns null for a mismatched, private, unreferenced, or non-video background", async () => {
    const other = "d".repeat(64);
    mockGetReference.mockResolvedValueOnce(referenceResponse(other));
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();

    const base = referenceResponse(HASH);
    const privateResponse = {
      ...base,
      asset: { ...base.asset, visibility: "private" as const },
    };
    mockGetReference.mockResolvedValueOnce(privateResponse);
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();

    const unreferenced = referenceResponse(HASH);
    unreferenced.asset.referenced = false;
    mockGetReference.mockResolvedValueOnce(unreferenced);
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();

    mockGetReference.mockResolvedValueOnce(referenceResponse(HASH));
    mockGetManifest.mockResolvedValueOnce(imageManifest());
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();
    expect(mockGetManifest).toHaveBeenCalledTimes(1);
  });

  it("fails closed on a missing reference or service error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockGetReference.mockRejectedValueOnce(new MediaServiceError(404, "not_found"));
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();

    mockGetReference.mockRejectedValueOnce(new Error("media down"));
    await expect(getHomeBackgroundStatus(HASH)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("home background status"));
    warn.mockRestore();
  });
});

describe("background delivery views", () => {
  it("maps an image manifest to ordered picture sources with public URLs", () => {
    const view = publicBackgroundView(imageManifest(), HASH);
    expect(view?.kind).toBe("image");
    if (view?.kind !== "image" || !view.picture) throw new Error("expected image view");
    expect(view.picture.sources.map((source) => source.type)).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(view.picture.img.src).toBe(`/media/public/${HASH}/sm.jpg`);
    expect(view.alt).toBe("");
    expect(view.loading).toBe("eager");
  });

  it("maps a video manifest to ready sources and a poster picture", () => {
    const view = publicBackgroundView(videoManifest(), HASH);
    expect(view?.kind).toBe("video");
    if (view?.kind !== "video") throw new Error("expected video view");
    expect(view.sources.map((source) => source.file)).toEqual(["h264.mp4"]);
    expect(view.posterJpegUrl).toBe(`/media/public/${HASH}/poster.jpg`);
    expect(view.hasPending).toBe(true);
    expect(view.poster?.sources.map((source) => source.type)).toEqual([
      "image/avif",
      "image/webp",
    ]);
  });

  it("rejects non-background manifests and returns null without a manifest", () => {
    expect(backgroundDeliveryView(null, (file) => file)).toBeNull();
    expect(
      publicBackgroundView(
        {
          ...imageManifest(),
          kind: "document",
          image: undefined,
          ext: "pdf",
          mime: "application/pdf",
        } as unknown as MediaManifest,
        HASH,
      ),
    ).toBeNull();
  });
});

describe("setBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("writes an atomic reference with an empty opaque payload", async () => {
    mockPutReference.mockResolvedValue(referenceResponse());
    await setBackground(HOME_BACKGROUND_KEY, HASH);
    expect(mockPutReference).toHaveBeenCalledWith(
      "web-starter-app",
      HOME_BACKGROUND_KEY,
      HASH,
      {},
      [],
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
    await expect(setBackground(HOME_BACKGROUND_KEY, HASH)).rejects.toThrow("media down");
  });

  it("treats a timed-out reference write as success when the read matches", async () => {
    mockPutReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockResolvedValue(referenceResponse(HASH));
    await expect(setBackground(HOME_BACKGROUND_KEY, HASH)).resolves.toBeUndefined();
  });

  it("rethrows a timed-out reference write when the read does not match", async () => {
    mockPutReference.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetReference.mockResolvedValue(referenceResponse("d".repeat(64)));
    await expect(setBackground(HOME_BACKGROUND_KEY, HASH)).rejects.toBeInstanceOf(
      MediaServiceError,
    );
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
    mockGetReference.mockResolvedValue(referenceResponse());
    await expect(setBackground(ADMIN_BACKGROUND_KEY, null)).rejects.toBeInstanceOf(
      MediaServiceError,
    );
  });
});
