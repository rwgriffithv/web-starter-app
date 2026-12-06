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
  setBackground,
} from "./backgrounds";
import { deleteMedia } from "./media-client";
import { deleteSiteConfig, getSiteConfig, setSiteConfig } from "./site-config";

const mockGetSiteConfig = vi.mocked(getSiteConfig);
const mockSetSiteConfig = vi.mocked(setSiteConfig);
const mockDeleteSiteConfig = vi.mocked(deleteSiteConfig);
const mockDeleteMedia = vi.mocked(deleteMedia);

const HASH = "c".repeat(64);
const OTHER_HASH = "d".repeat(64);
const stored = JSON.stringify({ hash: HASH, file: "lg.webp", kind: "image", mime: "image/png" });

describe("parseBackground", () => {
  it("parses a valid background", () => {
    expect(
      parseBackground(JSON.stringify({ hash: HASH, file: "lg.webp", kind: "image", mime: "image/png" })),
    ).toEqual({ hash: HASH, file: "lg.webp", kind: "image", mime: "image/png" });
  });

  it("rejects invalid hashes, kinds, and malformed JSON", () => {
    expect(parseBackground("not-json")).toBeNull();
    expect(parseBackground(JSON.stringify({ hash: "abc", file: "lg.webp", kind: "image", mime: "image/png" }))).toBeNull();
    expect(parseBackground(JSON.stringify({ hash: HASH, file: "lg.webp", kind: "audio", mime: "audio/mpeg" }))).toBeNull();
    expect(parseBackground(null)).toBeNull();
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

  it("purges the previous media when no background references it", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );

    await setBackground(HOME_BACKGROUND_KEY, {
      hash: OTHER_HASH,
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });

    expect(mockSetSiteConfig).toHaveBeenCalledWith(HOME_BACKGROUND_KEY, expect.any(String));
    expect(mockDeleteMedia).toHaveBeenCalledWith(HASH, true);
  });

  it("keeps media still referenced by the other background", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY || key === ADMIN_BACKGROUND_KEY ? stored : undefined,
    );

    await setBackground(HOME_BACKGROUND_KEY, null);

    expect(mockDeleteSiteConfig).toHaveBeenCalledWith(HOME_BACKGROUND_KEY);
    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it("does not purge when the hash is unchanged", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );
    const media = parseBackground(stored);
    expect(media).not.toBeNull();

    await setBackground(HOME_BACKGROUND_KEY, media);

    expect(mockDeleteMedia).not.toHaveBeenCalled();
  });

  it("ignores purge failures", async () => {
    mockGetSiteConfig.mockImplementation((key) =>
      key === HOME_BACKGROUND_KEY ? stored : undefined,
    );
    mockDeleteMedia.mockRejectedValue(new Error("media down"));

    await expect(setBackground(HOME_BACKGROUND_KEY, null)).resolves.toBeUndefined();
  });
});
