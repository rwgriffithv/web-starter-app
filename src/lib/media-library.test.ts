import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./media-client", () => ({
  MEDIA_READ_TIMEOUT_MS: 3000,
  mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
  listMediaReferences: vi.fn(),
}));

import { listMediaReferences } from "./media-client";
import {
  LIBRARY_REFERENCE_PREFIX,
  libraryReferenceKey,
  listLibraryItems,
  parseLibraryPayload,
} from "./media-library";

const mockList = vi.mocked(listMediaReferences);

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);

function entry(assetId: string, payload: unknown, key = `library:${assetId}`) {
  return {
    ref: {
      namespace: "web-starter-app",
      key,
      assetId,
      payload,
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

describe("library reference helpers", () => {
  it("builds and validates library keys", () => {
    expect(libraryReferenceKey(HASH)).toBe(`library:${HASH}`);
    expect(() => libraryReferenceKey("not-a-hash")).toThrow("invalid media asset id");
  });

  it("parses only complete app-owned payloads", () => {
    expect(parseLibraryPayload({ file: "lg.webp", kind: "image", mime: "image/png" })).toEqual({
      file: "lg.webp",
      kind: "image",
      mime: "image/png",
    });
    expect(parseLibraryPayload({ file: "../x", kind: "image", mime: "image/png" })).toBeNull();
    expect(parseLibraryPayload({ file: "x.webp", kind: "other", mime: "x/y" })).toBeNull();
    expect(parseLibraryPayload(null)).toBeNull();
  });
});

describe("listLibraryItems", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists the app namespace with the exact library prefix", async () => {
    mockList.mockResolvedValue({
      items: [entry(HASH, { file: "lg.webp", kind: "image", mime: "image/png" })],
      total: 1,
      limit: 200,
      offset: 0,
    });

    await expect(listLibraryItems()).resolves.toEqual([
      {
        key: `library:${HASH}`,
        mediaId: HASH,
        file: "lg.webp",
        kind: "image",
        mime: "image/png",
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

  it("skips malformed or mismatched references but keeps valid ones", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mismatched = entry(OTHER, { file: "lg.webp", kind: "image", mime: "image/png" }, `library:${HASH}`);
    mismatched.ref.assetId = HASH;
    mockList.mockResolvedValue({
      items: [
        entry(HASH, { file: "lg.webp", kind: "image", mime: "image/png" }),
        entry(OTHER, { file: "bad" }),
        mismatched,
      ],
      total: 3,
      limit: 200,
      offset: 0,
    });
    const items = await listLibraryItems();
    expect(items.map((item) => item.mediaId)).toEqual([HASH]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("pages until the reported total is reached", async () => {
    mockList
      .mockResolvedValueOnce({
        items: [entry(HASH, { file: "lg.webp", kind: "image", mime: "image/png" })],
        total: 2,
        limit: 1,
        offset: 0,
      })
      .mockResolvedValueOnce({
        items: [entry(OTHER, { file: "lg.webp", kind: "image", mime: "image/png" })],
        total: 2,
        limit: 1,
        offset: 1,
      });
    const items = await listLibraryItems();
    expect(items).toHaveLength(2);
    expect(mockList).toHaveBeenCalledTimes(2);
  });
});
