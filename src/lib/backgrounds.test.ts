import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./site-config", () => ({
  getSiteConfig: vi.fn(),
  setSiteConfig: vi.fn(),
  deleteSiteConfig: vi.fn(),
}));
vi.mock("./media-client", () => ({
  deleteMedia: vi.fn(),
  signMediaUrl: vi.fn(),
}));

import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  parseBackground,
  pickImageVariantFile,
  privateBackgroundUrl,
  setBackground,
} from "./backgrounds";
import { deleteMedia, signMediaUrl } from "./media-client";
import { deleteSiteConfig, getSiteConfig, setSiteConfig } from "./site-config";

const mockGetSiteConfig = vi.mocked(getSiteConfig);
const mockSetSiteConfig = vi.mocked(setSiteConfig);
const mockDeleteSiteConfig = vi.mocked(deleteSiteConfig);
const mockDeleteMedia = vi.mocked(deleteMedia);
const mockSignMediaUrl = vi.mocked(signMediaUrl);

const HASH = "c".repeat(64);
const OTHER_HASH = "d".repeat(64);
const stored = JSON.stringify({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" });

describe("parseBackground", () => {
  it("parses a valid background", () => {
    expect(
      parseBackground(JSON.stringify({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" })),
    ).toEqual({ mediaId: HASH, file: "lg.webp", kind: "image", mime: "image/png" });
  });

  it("rejects invalid media ids, kinds, and malformed JSON", () => {
    expect(parseBackground("not-json")).toBeNull();
    expect(parseBackground(JSON.stringify({ mediaId: "abc", file: "lg.webp", kind: "image", mime: "image/png" }))).toBeNull();
    expect(parseBackground(JSON.stringify({ mediaId: HASH, file: "lg.webp", kind: "audio", mime: "audio/mpeg" }))).toBeNull();
    expect(parseBackground(null)).toBeNull();
  });

  it("does not accept the legacy hash field", () => {
    expect(
      parseBackground(JSON.stringify({ hash: HASH, file: "lg.webp", kind: "image", mime: "image/png" })),
    ).toBeNull();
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

describe("setBackground", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDeleteMedia.mockResolvedValue({ success: true, purged: true });
  });

  it("soft-deletes the previous media when no background references it", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );

    await setBackground(HOME_BACKGROUND_KEY, {
      mediaId: OTHER_HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });

    expect(mockSetSiteConfig).toHaveBeenCalledWith(HOME_BACKGROUND_KEY, expect.any(String));
    expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
  });

  it("keeps media still referenced by the other background", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY || key === ADMIN_BACKGROUND_KEY ? stored : undefined,
    );

    await setBackground(HOME_BACKGROUND_KEY, null);

    expect(mockDeleteSiteConfig).toHaveBeenCalledWith(HOME_BACKGROUND_KEY);
    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it("does not delete when the media id is unchanged", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );
    const media = parseBackground(stored);
    expect(media).not.toBeNull();

    await setBackground(HOME_BACKGROUND_KEY, media);

    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it("ignores delete failures", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );
    mockDeleteMedia.mockRejectedValue(new Error("media down"));

    await expect(setBackground(HOME_BACKGROUND_KEY, null)).resolves.toBeUndefined();
  });
});

describe("privateBackgroundUrl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("signs the reference by media id", async () => {
    mockSignMediaUrl.mockResolvedValue({ url: "/media/private/signed", exp: 1, ttl: 600 });
    await expect(privateBackgroundUrl(parseBackground(stored))).resolves.toBe(
      "/media/private/signed",
    );
    expect(mockSignMediaUrl).toHaveBeenCalledWith(HASH, "lg.webp");
  });

  it("returns null when there is no background or signing fails", async () => {
    await expect(privateBackgroundUrl(null)).resolves.toBeNull();
    mockSignMediaUrl.mockRejectedValue(new Error("media down"));
    await expect(privateBackgroundUrl(parseBackground(stored))).resolves.toBeNull();
  });
});
