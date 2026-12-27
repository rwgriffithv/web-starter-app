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
    MEDIA_READ_TIMEOUT_MS: 3000,
    MediaServiceError,
    mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
    listMediaReferences: vi.fn(),
    getMediaManifests: vi.fn(),
    deleteMediaReference: vi.fn(),
    getMediaReference: vi.fn(),
    listMediaTags: vi.fn(),
    getMediaTag: vi.fn(),
    createMediaTag: vi.fn(),
    renameMediaTag: vi.fn(),
    deleteMediaTag: vi.fn(),
    replaceMediaReferenceTags: vi.fn(),
  };
});

import {
  createMediaTag,
  deleteMediaReference,
  deleteMediaTag,
  getMediaManifests,
  getMediaReference,
  getMediaTag,
  listMediaReferences,
  listMediaTags,
  MediaServiceError,
  mediaReferenceNamespace,
  renameMediaTag,
  replaceMediaReferenceTags,
  type MediaManifest,
} from "./media-client";
import {
  LIBRARY_REFERENCE_PREFIX,
  createLibraryTag,
  deleteLibraryItem,
  deleteLibraryTag,
  getLibraryManifests,
  getLibraryTag,
  libraryReferenceKey,
  listLibraryPage,
  listLibraryTags,
  renameLibraryTag,
  replaceLibraryItemTags,
} from "./media-library";

const mockList = vi.mocked(listMediaReferences);
const mockManifests = vi.mocked(getMediaManifests);
const mockDeleteReference = vi.mocked(deleteMediaReference);
const mockGetReference = vi.mocked(getMediaReference);
const mockListTags = vi.mocked(listMediaTags);
const mockGetTag = vi.mocked(getMediaTag);
const mockCreateTag = vi.mocked(createMediaTag);
const mockRenameTag = vi.mocked(renameMediaTag);
const mockDeleteTag = vi.mocked(deleteMediaTag);
const mockReplaceTags = vi.mocked(replaceMediaReferenceTags);
const mockNamespace = vi.mocked(mediaReferenceNamespace);

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const TAG_ID = "d".repeat(64);

function tag(overrides: Record<string, unknown> = {}) {
  return {
    id: TAG_ID,
    namespace: "web-starter-app",
    name: "Hero",
    referenceCount: 2,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...overrides,
  };
}

function entry(
  assetId: string,
  options: {
    key?: string;
    refAssetId?: string;
    visibility?: "public" | "private";
    tags?: Array<{ id: string; name: string }>;
  } = {},
) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: options.key ?? `library:${assetId}`,
      assetId: options.refAssetId ?? assetId,
      payload: {},
      tags: options.tags ?? [],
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
      visibility: options.visibility ?? ("private" as const),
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

function timedOut(): MediaServiceError {
  return new MediaServiceError(0, "media service timeout", { timedOut: true });
}

describe("library reference helpers", () => {
  it("builds and validates library keys", () => {
    expect(libraryReferenceKey(HASH)).toBe(`library:${HASH}`);
    expect(() => libraryReferenceKey("not-a-hash")).toThrow("invalid media asset id");
  });
});

describe("listLibraryPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("requests one bounded visibility-scoped page with filters and maps tag metadata", async () => {
    mockList.mockResolvedValue({
      items: [
        entry(HASH, {
          visibility: "public",
          tags: [{ id: TAG_ID, name: "Hero" }],
        }),
      ],
      total: 7,
      limit: 24,
      offset: 24,
    });

    await expect(
      listLibraryPage({
        visibility: "public",
        q: "strasse",
        tag: TAG_ID,
        kinds: ["image", "video"],
        limit: 24,
        offset: 24,
      }),
    ).resolves.toEqual({
      items: [
        {
          key: `library:${HASH}`,
          mediaId: HASH,
          originalName: "photo.png",
          ext: "png",
          mime: "image/png",
          kind: "image",
          visibility: "public",
          tags: [{ id: TAG_ID, name: "Hero" }],
          width: 100,
          height: 50,
          createdAt: "2026-12-11T00:00:00Z",
        },
      ],
      total: 7,
      limit: 24,
      offset: 24,
    });
    expect(mockList).toHaveBeenCalledWith("web-starter-app", LIBRARY_REFERENCE_PREFIX, {
      visibility: "public",
      limit: 24,
      offset: 24,
      timeoutMs: 3000,
      q: "strasse",
      tag: TAG_ID,
      kinds: ["image", "video"],
    });
  });

  it("clamps page bounds and omits empty filter options", async () => {
    mockList.mockResolvedValue({ items: [], total: 0, limit: 50, offset: 0 });
    await listLibraryPage({ visibility: "private", limit: 500, offset: -3 });
    await listLibraryPage({ visibility: "private", q: "", tag: "", kinds: [], limit: 0 });
    expect(mockList.mock.calls[0]?.[2]).toEqual({
      visibility: "private",
      limit: 50,
      offset: 0,
      timeoutMs: 3000,
    });
    expect(mockList.mock.calls[1]?.[2]).toEqual({
      visibility: "private",
      limit: 24,
      offset: 0,
      timeoutMs: 3000,
    });
  });

  it("skips and logs references whose ref/asset ids disagree or cross the requested tab visibility", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockList.mockResolvedValue({
      items: [
        entry(HASH, { visibility: "private" }),
        entry(OTHER, { key: `library:${HASH}`, refAssetId: HASH, visibility: "private" }),
        entry(TAG_ID, { visibility: "public" }),
      ],
      total: 3,
      limit: 24,
      offset: 0,
    });
    const page = await listLibraryPage({ visibility: "private" });
    expect(page.items.map((item) => item.mediaId)).toEqual([HASH]);
    expect(page.total).toBe(3);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).toContain("asset mismatch");
    expect(String(warn.mock.calls[1]?.[0])).toContain("visibility mismatch");
    warn.mockRestore();
  });
});

describe("library tag helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("lists tags in the app namespace with bounded pagination and optional search", async () => {
    const page = { items: [tag()], total: 1, limit: 20, offset: 0 };
    mockListTags.mockResolvedValue(page);
    await expect(listLibraryTags({ q: "he", limit: 999, offset: 1 })).resolves.toEqual(page);
    expect(mockListTags).toHaveBeenCalledWith("web-starter-app", {
      limit: 50,
      offset: 1,
      timeoutMs: 3000,
      q: "he",
    });
    await listLibraryTags({ q: "" });
    expect(mockListTags).toHaveBeenLastCalledWith("web-starter-app", {
      limit: 20,
      offset: 0,
      timeoutMs: 3000,
    });
  });

  it("reads only app-namespace tags and treats malformed or missing ids as null", async () => {
    mockGetTag.mockResolvedValueOnce(tag());
    await expect(getLibraryTag(TAG_ID)).resolves.toEqual(tag());
    mockGetTag.mockResolvedValueOnce(tag({ namespace: "other-app" }));
    await expect(getLibraryTag(TAG_ID)).resolves.toBeNull();
    mockGetTag.mockRejectedValueOnce(new MediaServiceError(404, "tag_not_found"));
    await expect(getLibraryTag(TAG_ID)).resolves.toBeNull();
    await expect(getLibraryTag("bad")).resolves.toBeNull();
    expect(mockGetTag).toHaveBeenCalledTimes(3);
  });

  it("surfaces non-404 tag read failures", async () => {
    const failure = new MediaServiceError(503, "unavailable");
    mockGetTag.mockRejectedValue(failure);
    await expect(getLibraryTag(TAG_ID)).rejects.toBe(failure);
  });

  it("creates tags only in the app namespace", async () => {
    mockCreateTag.mockResolvedValue(tag());
    await expect(createLibraryTag("Hero")).resolves.toEqual(tag());
    expect(mockCreateTag).toHaveBeenCalledWith("web-starter-app", "Hero");
  });

  it("renames only existing app-namespace tags", async () => {
    mockGetTag.mockResolvedValueOnce(tag({ namespace: "other-app" }));
    await expect(renameLibraryTag(TAG_ID, "Renamed")).rejects.toMatchObject({ status: 404 });
    expect(mockRenameTag).not.toHaveBeenCalled();

    mockGetTag.mockResolvedValueOnce(tag());
    mockRenameTag.mockResolvedValue(tag({ name: "Renamed" }));
    await expect(renameLibraryTag(TAG_ID, "Renamed")).resolves.toMatchObject({
      name: "Renamed",
    });
    expect(mockRenameTag).toHaveBeenCalledWith(TAG_ID, "Renamed");
  });

  it("deletes only existing app-namespace tags and treats missing/foreign ids as a no-op", async () => {
    mockGetTag.mockResolvedValueOnce(tag({ namespace: "other-app" }));
    await expect(deleteLibraryTag(TAG_ID)).resolves.toBeUndefined();
    mockGetTag.mockRejectedValueOnce(new MediaServiceError(404, "tag_not_found"));
    await expect(deleteLibraryTag(TAG_ID)).resolves.toBeUndefined();
    expect(mockDeleteTag).not.toHaveBeenCalled();

    mockGetTag.mockResolvedValueOnce(tag());
    mockDeleteTag.mockResolvedValue({ success: true });
    await expect(deleteLibraryTag(TAG_ID)).resolves.toBeUndefined();
    expect(mockDeleteTag).toHaveBeenCalledWith(TAG_ID);
  });

  it("reconciles an ambiguous tag-delete timeout only when the tag is confirmed absent", async () => {
    mockGetTag.mockResolvedValueOnce(tag());
    mockDeleteTag.mockRejectedValueOnce(timedOut());
    mockGetTag.mockRejectedValueOnce(new MediaServiceError(404, "tag_not_found"));
    await expect(deleteLibraryTag(TAG_ID)).resolves.toBeUndefined();

    const timeout = timedOut();
    mockGetTag.mockResolvedValueOnce(tag());
    mockDeleteTag.mockRejectedValueOnce(timeout);
    mockGetTag.mockResolvedValueOnce(tag());
    await expect(deleteLibraryTag(TAG_ID)).rejects.toBe(timeout);
  });

  it("replaces library reference tags and reconciles only a matching timed-out write", async () => {
    const current = entry(HASH, { tags: [{ id: TAG_ID, name: "Hero" }] });
    mockReplaceTags.mockResolvedValueOnce(current);
    await expect(replaceLibraryItemTags(HASH, [TAG_ID])).resolves.toEqual(current);
    expect(mockReplaceTags).toHaveBeenCalledWith(
      "web-starter-app",
      `library:${HASH}`,
      [TAG_ID],
    );

    const timeout = timedOut();
    mockReplaceTags.mockRejectedValueOnce(timeout);
    mockGetReference.mockResolvedValueOnce(current);
    await expect(replaceLibraryItemTags(HASH, [TAG_ID])).resolves.toEqual(current);

    mockReplaceTags.mockRejectedValueOnce(timeout);
    mockGetReference.mockResolvedValueOnce(entry(HASH));
    await expect(replaceLibraryItemTags(HASH, [TAG_ID])).rejects.toBe(timeout);

    mockReplaceTags.mockRejectedValueOnce(timeout);
    mockGetReference.mockRejectedValueOnce(new MediaServiceError(503, "unavailable"));
    await expect(replaceLibraryItemTags(HASH, [TAG_ID])).rejects.toBe(timeout);

    const failure = new MediaServiceError(400, '{"error":"invalid_tag_id"}');
    mockReplaceTags.mockRejectedValueOnce(failure);
    await expect(replaceLibraryItemTags(HASH, [TAG_ID])).rejects.toBe(failure);
    expect(mockGetReference).toHaveBeenCalledTimes(3);
  });
});

describe("deleteLibraryItem", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNamespace.mockReturnValue("web-starter-app");
  });

  it("deletes only the derived library reference for the validated asset id", async () => {
    mockDeleteReference.mockResolvedValue({ success: true });
    await expect(deleteLibraryItem(HASH)).resolves.toBeUndefined();
    expect(mockDeleteReference).toHaveBeenCalledWith("web-starter-app", `library:${HASH}`);
    expect(mockGetReference).not.toHaveBeenCalled();
  });

  it("rejects malformed asset ids before any network call", async () => {
    await expect(deleteLibraryItem("not-a-hash")).rejects.toThrow("invalid media asset id");
    expect(mockDeleteReference).not.toHaveBeenCalled();
    expect(mockGetReference).not.toHaveBeenCalled();
  });

  it("reconciles an ambiguous delete timeout when the reference is absent", async () => {
    mockDeleteReference.mockRejectedValue(timedOut());
    mockGetReference.mockRejectedValue(new MediaServiceError(404, "reference_not_found"));
    await expect(deleteLibraryItem(HASH)).resolves.toBeUndefined();
    expect(mockGetReference).toHaveBeenCalledWith("web-starter-app", `library:${HASH}`, {
      timeoutMs: 3000,
    });
  });

  it("keeps a timed-out delete as an error when the reference is still present", async () => {
    const timeout = timedOut();
    mockDeleteReference.mockRejectedValue(timeout);
    mockGetReference.mockResolvedValue(entry(HASH));
    await expect(deleteLibraryItem(HASH)).rejects.toBe(timeout);
  });

  it("keeps a timed-out delete as an error when the reference cannot be read", async () => {
    const timeout = timedOut();
    mockDeleteReference.mockRejectedValue(timeout);
    mockGetReference.mockRejectedValue(new MediaServiceError(503, "unavailable"));
    await expect(deleteLibraryItem(HASH)).rejects.toBe(timeout);
  });

  it("does not reconcile non-timeout delete failures", async () => {
    const failure = new MediaServiceError(503, "unavailable");
    mockDeleteReference.mockRejectedValue(failure);
    await expect(deleteLibraryItem(HASH)).rejects.toBe(failure);
    expect(mockGetReference).not.toHaveBeenCalled();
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
      mime: "image/png",
      kind: "image" as const,
      visibility: "private" as const,
      tags: [],
      width: 100,
      height: 50,
      createdAt: "",
    },
    {
      key: `library:${OTHER}`,
      mediaId: OTHER,
      originalName: "photo.png",
      ext: "png",
      mime: "image/png",
      kind: "image" as const,
      visibility: "private" as const,
      tags: [],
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
