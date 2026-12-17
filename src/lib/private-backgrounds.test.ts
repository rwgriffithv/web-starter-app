import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./media-capabilities", () => ({
  mintMediaReadCapability: vi.fn(),
  privateMediaUrl: vi.fn(
    (mediaId: string, file: string, cap: string) =>
      `/media/private/${mediaId}/${file}?cap=${encodeURIComponent(cap)}`,
  ),
}));
vi.mock("./private-media-settings", () => ({
  privateReadTtlSeconds: vi.fn(),
}));
vi.mock("./media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    MEDIA_READ_TIMEOUT_MS: 3000,
    mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
    getMediaManifest: vi.fn(),
    getMediaReference: vi.fn(),
    deleteMediaReference: vi.fn(),
    putMediaReference: vi.fn(),
    publicMediaUrl: vi.fn(
      (mediaId: string, file: string) => `/media/public/${mediaId}/${file}`,
    ),
    MediaServiceError,
  };
});

import { ADMIN_BACKGROUND_KEY } from "./backgrounds";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import { getMediaManifest, type MediaManifest } from "./media-client";
import { privateReadTtlSeconds } from "./private-media-settings";
import { privateBackgroundView } from "./private-backgrounds";

const mockMint = vi.mocked(mintMediaReadCapability);
const mockUrl = vi.mocked(privateMediaUrl);
const mockTtl = vi.mocked(privateReadTtlSeconds);
const mockManifest = vi.mocked(getMediaManifest);

function hash(char: string): string {
  return char.repeat(64);
}

function capability(token = "cap-token") {
  return {
    token,
    jti: "jti",
    expiresAt: 1,
    purpose: "media_read_reference",
    audience: "media",
    sub: "user:1",
  };
}

function imageManifest(assetId: string): MediaManifest {
  return {
    assetId,
    blobId: "b".repeat(64),
    originalName: "photo.png",
    kind: "image",
    mime: "image/png",
    ext: "png",
    size: 100,
    width: 640,
    height: 480,
    durationMs: null,
    image: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [{ file: "sm.avif", width: 640, height: 480, size: null }],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [{ file: "sm.webp", width: 640, height: 480, size: null }],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [{ file: "sm.jpg", width: 640, height: 480, size: null }],
        },
      ],
    },
  };
}

function videoManifest(assetId: string): MediaManifest {
  return {
    assetId,
    blobId: "b".repeat(64),
    originalName: "clip.mp4",
    kind: "video",
    mime: "video/mp4",
    ext: "mp4",
    size: 100,
    width: 640,
    height: 360,
    durationMs: 1000,
    poster: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [{ file: "poster.avif", width: 640, height: 360, size: 4 }],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [{ file: "poster.webp", width: 640, height: 360, size: 5 }],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [{ file: "poster.jpg", width: 640, height: 360, size: 6 }],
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
        audioCodec: null,
        width: 640,
        height: 360,
        durationMs: 1000,
        size: 50,
        status: "ready",
      },
      {
        variant: "h264",
        file: "h264.mp4",
        format: "mp4",
        mime: "video/mp4",
        videoCodec: "h264",
        audioCodec: null,
        width: null,
        height: null,
        durationMs: null,
        size: null,
        status: "pending",
      },
    ],
  };
}

describe("privateBackgroundView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("returns null without a session or background", async () => {
    await expect(privateBackgroundView({ mediaId: hash("a") }, null)).resolves.toBeNull();
    await expect(privateBackgroundView(null, "session")).resolves.toBeNull();
    expect(mockMint).not.toHaveBeenCalled();
    expect(mockManifest).not.toHaveBeenCalled();
  });

  it("mints one reference-scoped capability and builds an image view", async () => {
    const mediaId = hash("1");
    mockManifest.mockResolvedValue(imageManifest(mediaId));
    const delivery = await privateBackgroundView({ mediaId }, "session-1");
    expect(delivery?.mediaId).toBe(mediaId);
    expect(delivery?.urlScope).toEqual({ visibility: "private", capability: "cap-token" });
    const view = delivery?.view;
    expect(view?.kind).toBe("image");
    if (view?.kind !== "image" || !view.picture) throw new Error("expected image view");
    expect(view.picture.img.src).toBe(
      `/media/private/${mediaId}/sm.jpg?cap=cap-token`,
    );
    expect(view.picture.sources[0]?.srcSet).toContain(
      `/media/private/${mediaId}/sm.avif?cap=cap-token`,
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session-1",
      { kind: "reference", namespace: "web-starter-app", key: ADMIN_BACKGROUND_KEY },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
    expect(mockManifest).toHaveBeenCalledWith(mediaId, { timeoutMs: 3000 });
    const tokens = mockUrl.mock.calls.map(([, , token]) => token);
    expect(new Set(tokens)).toEqual(new Set(["cap-token"]));
  });

  it("uses the same capability for video sources and the poster chain", async () => {
    const mediaId = hash("2");
    mockManifest.mockResolvedValue(videoManifest(mediaId));
    const delivery = await privateBackgroundView({ mediaId }, "session-2");
    expect(delivery?.mediaId).toBe(mediaId);
    expect(delivery?.urlScope).toEqual({ visibility: "private", capability: "cap-token" });
    const view = delivery?.view;
    expect(view?.kind).toBe("video");
    if (view?.kind !== "video") throw new Error("expected video view");
    expect(view.sources).toEqual([
      {
        variant: "av1",
        file: "av1.webm",
        url: `/media/private/${mediaId}/av1.webm?cap=cap-token`,
        type: "video/webm",
      },
    ]);
    expect(view.posterJpegUrl).toBe(
      `/media/private/${mediaId}/poster.jpg?cap=cap-token`,
    );
    expect(view.hasPending).toBe(true);
    expect(mockMint).toHaveBeenCalledTimes(1);
    const tokens = mockUrl.mock.calls.map(([, , token]) => token);
    expect(new Set(tokens)).toEqual(new Set(["cap-token"]));
  });

  it("fails closed when the capability lifetime is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockTtl.mockResolvedValue(null);
    await expect(
      privateBackgroundView({ mediaId: hash("3") }, "session-3"),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("admin background capability"));
    expect(mockMint).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails closed when the manifest read or mint fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mediaId = hash("4");
    mockManifest.mockRejectedValueOnce(new Error("media down"));
    await expect(privateBackgroundView({ mediaId }, "session-4")).resolves.toBeNull();
    mockMint.mockRejectedValueOnce(new Error("auth down"));
    mockManifest.mockResolvedValueOnce(imageManifest(hash("5")));
    await expect(
      privateBackgroundView({ mediaId: hash("5") }, "session-5"),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("admin background capability"));
    warn.mockRestore();
  });

  it("rejects non-background manifest kinds", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mediaId = hash("6");
    mockManifest.mockResolvedValue({
      assetId: mediaId,
      blobId: "b".repeat(64),
      originalName: "doc.pdf",
      kind: "document",
      mime: "application/pdf",
      ext: "pdf",
      size: 100,
      width: null,
      height: null,
      durationMs: null,
    });
    await expect(privateBackgroundView({ mediaId }, "session-6")).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
