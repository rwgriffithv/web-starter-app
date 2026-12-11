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
  listMediaReferences: vi.fn(),
}));

import { mintMediaReadCapability } from "./media-capabilities";
import { privateReadTtlSeconds } from "./private-media-settings";
import { privateAssetUrls, privateLibraryUrls } from "./private-media";
import type { LibraryItem } from "./media-library";

const mockMint = vi.mocked(mintMediaReadCapability);
const mockTtl = vi.mocked(privateReadTtlSeconds);

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);

function capability(token = "cap-token") {
  return {
    token,
    jti: "jti",
    expiresAt: 1,
    purpose: "media_read_asset",
    audience: "media",
    sub: "user:1",
  };
}

function item(overrides: Partial<LibraryItem> = {}): LibraryItem {
  return {
    key: `library:${HASH}`,
    mediaId: HASH,
    file: "lg.webp",
    kind: "image",
    mime: "image/png",
    originalName: "photo.png",
    ext: "png",
    width: 100,
    height: 50,
    createdAt: "",
    ...overrides,
  };
}

describe("privateAssetUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("returns null without a session or asset", async () => {
    await expect(
      privateAssetUrls({ mediaId: HASH, file: "lg.webp", kind: "image" }, null),
    ).resolves.toBeNull();
    await expect(privateAssetUrls(null, "session")).resolves.toBeNull();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("mints one asset-scoped capability and covers the poster", async () => {
    await expect(
      privateAssetUrls({ mediaId: HASH, file: "original.mp4", kind: "video" }, "session"),
    ).resolves.toEqual({
      url: `/media/private/${HASH}/original.mp4?cap=cap-token`,
      posterUrl: `/media/private/${HASH}/poster.webp?cap=cap-token`,
    });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      { kind: "asset", assetId: HASH },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
  });

  it("fails closed on mint errors", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMint.mockRejectedValue(new Error("auth down"));
    await expect(
      privateAssetUrls({ mediaId: HASH, file: "lg.webp", kind: "image" }, "session"),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("asset capability"));
    warn.mockRestore();
  });
});

describe("privateLibraryUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("mints one namespace capability for every item", async () => {
    const urls = await privateLibraryUrls(
      [item(), item({ mediaId: OTHER, key: `library:${OTHER}`, kind: "video", file: "original.mp4" })],
      "session",
    );
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      { kind: "namespace", namespace: "web-starter-app", prefix: "library:" },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
    expect(urls.get(HASH)).toEqual({
      url: `/media/private/${HASH}/lg.webp?cap=cap-token`,
      posterUrl: null,
    });
    expect(urls.get(OTHER)).toEqual({
      url: `/media/private/${OTHER}/original.mp4?cap=cap-token`,
      posterUrl: `/media/private/${OTHER}/poster.webp?cap=cap-token`,
    });
  });

  it("returns an empty map without a session or items", async () => {
    await expect(privateLibraryUrls([item()], null)).resolves.toEqual(new Map());
    await expect(privateLibraryUrls([], "session")).resolves.toEqual(new Map());
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("returns an empty map when the namespace mint fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMint.mockRejectedValue(new Error("auth down"));
    await expect(privateLibraryUrls([item()], "session")).resolves.toEqual(new Map());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("library capability"));
    warn.mockRestore();
  });
});
