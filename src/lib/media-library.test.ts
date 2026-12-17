import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./media-client", () => ({
  MEDIA_READ_TIMEOUT_MS: 3000,
  mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
  listMediaReferences: vi.fn(),
  getMediaManifests: vi.fn(),
}));

import { getMediaManifests, listMediaReferences, type MediaManifest } from "./media-client";
import {
  LIBRARY_REFERENCE_PREFIX,
  getLibraryManifests,
  libraryReferenceKey,
  listLibraryItems,
} from "./media-library";

const mockList = vi.mocked(listMediaReferences);
const mockManifests = vi.mocked(getMediaManifests);

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);

function entry(assetId: string, key = `library:${assetId}`, refAssetId = assetId) {
  return {
    ref: {
      namespace: "web-starter-app",
      key,
      assetId: refAssetId,
      payload: {},
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: assetId,
      blobId: "c".repeat(64),
      originalName: "photo.png",
      mime: "image/png",
      ext: "png",
      size: 10,
      width: 100,
      height: 50,
      kind: "image" as const,
      visibility: "private" as const,
      createdAt: "2026-12-11T00:00:00Z",
      referenced: true,
      referencedAt: "2026-12-11T00:00:00Z",
      unreferencedAt: null,
    },
  };
}

function manifest(assetId: string): MediaManifest {
  return {
    assetId,
    blobId: "c".repeat(64),
    originalName: "photo.png",
    kind: "document",
    mime: "image/png",
    ext: "png",
    size: 10,
    width: 100,
    height: 50,
    durationMs: null,
  };
}

describe("library reference helpers", () => {
  it("builds and validates library keys", () => {
    expect(libraryReferenceKey(HASH)).toBe(`library:${HASH}`);
    expect(() => libraryReferenceKey("not-a-hash")).toThrow("invalid media asset id");
  });
});

describe("listLibraryItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists the app namespace with the exact library prefix and no payload selection", async () => {
    mockList.mockResolvedValue({
      items: [entry(HASH)],
      total: 1,
      limit: 200,
      offset: 0,
    });

    await expect(listLibraryItems()).resolves.toEqual([
      {
        key: `library:${HASH}`,
        mediaId: HASH,
        originalName: "photo.png",
        ext: "png",
        width: 100,
        height: 50,
        createdAt: "2026-12-11T00:00:00Z",
      },
    ]);
    expect(mockList).toHaveBeenCalledWith("web-starter-app", LIBRARY_REFERENCE_PREFIX, {
      limit: 200,
      offset: 0,
      timeoutMs: 3000,
    });
  });

  it("skips references whose ref and asset ids disagree", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mismatched = entry(OTHER, `library:${HASH}`, HASH);
    mockList.mockResolvedValue({
      items: [entry(HASH), mismatched],
      total: 2,
      limit: 200,
      offset: 0,
    });
    const items = await listLibraryItems();
    expect(items.map((item) => item.mediaId)).toEqual([HASH]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("pages until the reported total is reached", async () => {
    mockList
      .mockResolvedValueOnce({
        items: [entry(HASH)],
        total: 2,
        limit: 1,
        offset: 0,
      })
      .mockResolvedValueOnce({
        items: [entry(OTHER)],
        total: 2,
        limit: 1,
        offset: 1,
      });
    const items = await listLibraryItems();
    expect(items).toHaveLength(2);
    expect(mockList).toHaveBeenCalledTimes(2);
  });
});

describe("getLibraryManifests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const items = [
    {
      key: `library:${HASH}`,
      mediaId: HASH,
      originalName: "photo.png",
      ext: "png",
      width: 100,
      height: 50,
      createdAt: "",
    },
    {
      key: `library:${OTHER}`,
      mediaId: OTHER,
      originalName: "photo.png",
      ext: "png",
      width: 100,
      height: 50,
      createdAt: "",
    },
  ];

  it("returns an empty map without items or fetching", async () => {
    await expect(getLibraryManifests([])).resolves.toEqual(new Map());
    expect(mockManifests).not.toHaveBeenCalled();
  });

  it("batch-fetches manifests and maps them by asset id", async () => {
    mockManifests.mockResolvedValue([manifest(OTHER), manifest(HASH)]);
    const result = await getLibraryManifests(items);
    expect(result.get(HASH)?.assetId).toBe(HASH);
    expect(result.get(OTHER)?.assetId).toBe(OTHER);
    expect(mockManifests).toHaveBeenCalledWith([HASH, OTHER], { timeoutMs: 3000 });
  });

  it("fails closed to an empty map and logs read failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockManifests.mockRejectedValue(new Error("media down"));
    await expect(getLibraryManifests(items)).resolves.toEqual(new Map());
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("library manifest read"));
    warn.mockRestore();
  });
});
