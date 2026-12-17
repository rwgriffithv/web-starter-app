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
  getMediaManifests: vi.fn(),
}));

import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import { privateReadTtlSeconds } from "./private-media-settings";
import { privateAssetAccess, privateLibraryAccess } from "./private-media";

const mockMint = vi.mocked(mintMediaReadCapability);
const mockUrl = vi.mocked(privateMediaUrl);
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

describe("privateAssetAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("returns null without a session", async () => {
    await expect(privateAssetAccess(HASH, null)).resolves.toBeNull();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("mints one asset-scoped capability and covers every file of the asset", async () => {
    const access = await privateAssetAccess(HASH, "session-asset");
    expect(access).not.toBeNull();
    expect(access?.capability).toBe("cap-token");
    expect(access?.fileUrl(HASH, "av1.webm")).toBe(
      `/media/private/${HASH}/av1.webm?cap=cap-token`,
    );
    expect(access?.fileUrl(HASH, "poster.jpg")).toBe(
      `/media/private/${HASH}/poster.jpg?cap=cap-token`,
    );
    expect(mockMint).toHaveBeenCalledWith(
      "session-asset",
      { kind: "asset", assetId: HASH },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
    expect(mockMint).toHaveBeenCalledTimes(1);
    const tokens = mockUrl.mock.calls.map(([, , token]) => token);
    expect(new Set(tokens)).toEqual(new Set(["cap-token"]));
  });

  it("fails closed on mint errors and unavailable TTL", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMint.mockRejectedValueOnce(new Error("auth down"));
    await expect(privateAssetAccess(OTHER, "session-error")).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("asset capability"));

    mockTtl.mockResolvedValueOnce(null);
    await expect(privateAssetAccess("c".repeat(64), "session-ttl")).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("asset capability"));
    warn.mockRestore();
  });
});

describe("privateLibraryAccess", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTtl.mockResolvedValue(600);
    mockMint.mockResolvedValue(capability());
  });

  it("mints one namespace capability for every item in the library", async () => {
    const access = await privateLibraryAccess("session-library");
    expect(access).not.toBeNull();
    expect(access?.capability).toBe("cap-token");
    expect(access?.fileUrl(HASH, "sm.avif")).toBe(
      `/media/private/${HASH}/sm.avif?cap=cap-token`,
    );
    expect(access?.fileUrl(OTHER, "opus.opus")).toBe(
      `/media/private/${OTHER}/opus.opus?cap=cap-token`,
    );
    expect(mockMint).toHaveBeenCalledTimes(1);
    expect(mockMint).toHaveBeenCalledWith(
      "session-library",
      { kind: "namespace", namespace: "web-starter-app", prefix: "library:" },
      { ttlSeconds: 600, timeoutMs: 3000 },
    );
    const tokens = mockUrl.mock.calls.map(([, , token]) => token);
    expect(new Set(tokens)).toEqual(new Set(["cap-token"]));
  });

  it("returns null without a session", async () => {
    await expect(privateLibraryAccess(null)).resolves.toBeNull();
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("returns null when the namespace mint fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockMint.mockRejectedValueOnce(new Error("auth down"));
    await expect(privateLibraryAccess("session-library-error")).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("library capability"));
    warn.mockRestore();
  });
});
