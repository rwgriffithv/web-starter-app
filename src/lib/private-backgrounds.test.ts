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
vi.mock("./media-client", () => ({
  MEDIA_READ_TIMEOUT_MS: 3000,
  mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
  getMediaReference: vi.fn(),
  deleteMediaReference: vi.fn(),
  putMediaReference: vi.fn(),
  publicMediaUrl: vi.fn(
    (mediaId: string, file: string) => `/media/public/${mediaId}/${file}`,
  ),
  MediaServiceError: class MediaServiceError extends Error {},
}));

import { ADMIN_BACKGROUND_KEY } from "./backgrounds";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import { privateReadTtlSeconds } from "./private-media-settings";
import { privateBackgroundUrls } from "./private-backgrounds";

const mockMint = vi.mocked(mintMediaReadCapability);
const mockUrl = vi.mocked(privateMediaUrl);
const mockTtl = vi.mocked(privateReadTtlSeconds);

const HASH = "a".repeat(64);
const image = { mediaId: HASH, file: "lg.webp", kind: "image" as const, mime: "image/png" };
const video = { mediaId: HASH, file: "original.mp4", kind: "video" as const, mime: "video/mp4" };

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

describe("privateBackgroundUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("returns empty URLs without a session or background", async () => {
    await expect(privateBackgroundUrls(image, null)).resolves.toEqual({
      url: null,
      posterUrl: null,
    });
    await expect(privateBackgroundUrls(null, "session")).resolves.toEqual({
      url: null,
      posterUrl: null,
    });
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("mints one reference-scoped capability for an image", async () => {
    await expect(privateBackgroundUrls(image, "session")).resolves.toEqual({
      url: `/media/private/${HASH}/lg.webp?cap=cap-token`,
      posterUrl: null,
    });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      { kind: "reference", namespace: "web-starter-app", key: ADMIN_BACKGROUND_KEY },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
    expect(mockUrl).toHaveBeenCalledTimes(1);
  });

  it("uses the same capability for a video and its poster", async () => {
    await expect(privateBackgroundUrls(video, "session")).resolves.toEqual({
      url: `/media/private/${HASH}/original.mp4?cap=cap-token`,
      posterUrl: `/media/private/${HASH}/poster.webp?cap=cap-token`,
    });
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockUrl).toHaveBeenCalledTimes(2);
  });

  it("fails closed when the capability lifetime is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockTtl.mockResolvedValue(null);
    await expect(privateBackgroundUrls(image, "session")).resolves.toEqual({
      url: null,
      posterUrl: null,
    });
    expect(warn).toHaveBeenCalled();
    expect(mockMint).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("removes both URLs when minting fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMint.mockRejectedValue(new Error("auth down"));
    await expect(privateBackgroundUrls(video, "session")).resolves.toEqual({
      url: null,
      posterUrl: null,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("admin background capability"));
    warn.mockRestore();
  });
});
