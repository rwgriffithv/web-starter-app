import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/media-library", () => ({
  createLibraryTag: vi.fn(),
  deleteLibraryItem: vi.fn(),
  deleteLibraryTag: vi.fn(),
  getLibraryTag: vi.fn(),
  listLibraryTags: vi.fn(),
  renameLibraryTag: vi.fn(),
  replaceLibraryItemTags: vi.fn(),
}));
vi.mock("@/lib/media-client", () => {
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
  function mediaServiceErrorCode(error: MediaServiceError): string | null {
    try {
      const parsed: unknown = JSON.parse(error.body);
      if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
        const raw = (parsed as { error?: unknown }).error;
        return typeof raw === "string" && raw.length > 0
          ? raw.trim().split(/[\s:]/, 1)[0] ?? null
          : null;
      }
    } catch {
      return null;
    }
    return null;
  }
  return { MediaServiceError, mediaServiceErrorCode };
});
vi.mock("@/lib/observability", () => ({ logServerFailure: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import {
  createLibraryTag,
  deleteLibraryItem,
  deleteLibraryTag,
  getLibraryTag,
  listLibraryTags,
  renameLibraryTag,
  replaceLibraryItemTags,
} from "@/lib/media-library";
import { MediaServiceError } from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import {
  createLibraryTagAction,
  deleteLibraryItemAction,
  deleteLibraryTagAction,
  getLibraryTagAction,
  listLibraryTagsAction,
  renameLibraryTagAction,
  setLibraryItemTagsAction,
} from "./actions";

const HASH = "a".repeat(64);
const TAG = "b".repeat(64);
const OTHER_TAG = "c".repeat(64);

const mockIsAdmin = vi.mocked(isAdmin);
const mockCreateTag = vi.mocked(createLibraryTag);
const mockDeleteItem = vi.mocked(deleteLibraryItem);
const mockDeleteTag = vi.mocked(deleteLibraryTag);
const mockGetTag = vi.mocked(getLibraryTag);
const mockListTags = vi.mocked(listLibraryTags);
const mockRenameTag = vi.mocked(renameLibraryTag);
const mockReplaceTags = vi.mocked(replaceLibraryItemTags);
const mockLogFailure = vi.mocked(logServerFailure);
const mockRevalidate = vi.mocked(revalidatePath);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function tag(overrides: Record<string, unknown> = {}) {
  return {
    id: TAG,
    namespace: "web-starter-app",
    name: "Hero",
    referenceCount: 2,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
    ...overrides,
  };
}

function serviceError(status: number, body: string, timedOut = false): MediaServiceError {
  return new MediaServiceError(status, body, { timedOut });
}

function referenceResponse(tagIds: string[] = []) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: `library:${HASH}`,
      assetId: HASH,
      payload: {},
      tags: tagIds.map((id, index) => ({ id, name: `Tag ${index}` })),
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: HASH,
      blobId: "d".repeat(64),
      originalName: "photo.png",
      mime: "image/png",
      ext: "png",
      size: 1,
      width: 1,
      height: 1,
      kind: "image" as const,
      visibility: "private" as const,
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
});

describe("deleteLibraryItemAction", () => {
  it("rejects unauthorized callers before any media call", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockDeleteItem).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it("rejects missing and malformed media ids", async () => {
    expect(await deleteLibraryItemAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing media item.",
    });
    expect(await deleteLibraryItemAction(null, formData({ mediaId: "not-a-hash" }))).toEqual({
      success: false,
      error: "Invalid media item.",
    });
    expect(mockDeleteItem).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it("deletes the item and revalidates the library and asset-detail routes", async () => {
    mockDeleteItem.mockResolvedValue();
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: true,
    });
    expect(mockDeleteItem).toHaveBeenCalledWith(HASH);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/asset/[id]", "page");
  });

  it("returns a structured error and logs service failures without action secrets", async () => {
    const failure = new Error("media down");
    mockDeleteItem.mockRejectedValue(failure);
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "Failed to delete the library item.",
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(mockLogFailure).toHaveBeenCalledWith("library delete", failure);
    expect(mockLogFailure.mock.calls[0]?.[1]).not.toBeInstanceOf(FormData);
    expect(String(mockLogFailure.mock.calls[0]?.[1])).not.toContain("MEDIA_API_TOKEN");
  });

  it("reports an ambiguous timeout without logging or revalidating", async () => {
    mockDeleteItem.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });
});

describe("tag list/get actions", () => {
  it("reject unauthorized callers", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await listLibraryTagsAction({})).toEqual({ success: false, error: "Unauthorized." });
    expect(await getLibraryTagAction({ tagId: TAG })).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockListTags).not.toHaveBeenCalled();
    expect(mockGetTag).not.toHaveBeenCalled();
  });

  it("validates bounded list inputs and maps the tag page", async () => {
    mockListTags.mockResolvedValue({ items: [tag()], total: 1, limit: 20, offset: 0 });
    expect(
      await listLibraryTagsAction({ q: "mar", limit: 20, offset: 0 }),
    ).toEqual({ success: true, data: { items: [tag()], total: 1, limit: 20, offset: 0 } });
    expect(mockListTags).toHaveBeenCalledWith({ limit: 20, offset: 0, q: "mar" });
    expect(await listLibraryTagsAction({ q: 5 as never })).toEqual({
      success: false,
      error: "Enter a search query of at most 128 characters without control characters.",
    });
    expect(await listLibraryTagsAction({ q: "x".repeat(129) })).toMatchObject({
      success: false,
    });
    expect(await listLibraryTagsAction({ limit: 0 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    expect(await listLibraryTagsAction({ offset: -1 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    expect(mockListTags).toHaveBeenCalledTimes(1);
  });

  it("reads one tag and reports missing or malformed ids", async () => {
    mockGetTag.mockResolvedValue(tag());
    expect(await getLibraryTagAction({ tagId: TAG })).toEqual({
      success: true,
      data: tag(),
    });
    mockGetTag.mockResolvedValueOnce(null);
    expect(await getLibraryTagAction({ tagId: TAG })).toEqual({
      success: false,
      error: "That tag no longer exists.",
    });
    expect(await getLibraryTagAction({ tagId: "bad" })).toEqual({
      success: false,
      error: "Invalid tag.",
    });
    expect(mockGetTag).toHaveBeenCalledTimes(2);
  });

  it("maps list service failures and logs only safe metadata", async () => {
    mockListTags.mockRejectedValueOnce(serviceError(400, '{"error":"invalid_query secret-marker"}'));
    expect(await listLibraryTagsAction({ q: "secret-marker" })).toEqual({
      success: false,
      error: "Enter a search query of at most 128 characters without control characters.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockListTags.mockRejectedValueOnce(serviceError(500, "secret-marker"));
    expect(await listLibraryTagsAction({ q: "secret-marker" })).toEqual({
      success: false,
      error: "Could not load tags.",
    });
    expect(mockLogFailure).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
  });
});

describe("tag create/rename/delete actions", () => {
  it("reject unauthorized callers and invalid names/ids", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await createLibraryTagAction({ name: "Hero" })).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(await renameLibraryTagAction({ tagId: TAG, name: "Hero" })).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(await deleteLibraryTagAction({ tagId: TAG })).toEqual({
      success: false,
      error: "Unauthorized.",
    });

    mockIsAdmin.mockResolvedValue(true);
    expect(await createLibraryTagAction({ name: "" })).toMatchObject({ success: false });
    expect(await createLibraryTagAction({ name: "x".repeat(1025) })).toMatchObject({
      success: false,
    });
    expect(await createLibraryTagAction(null as never)).toMatchObject({ success: false });
    expect(await renameLibraryTagAction({ tagId: "bad", name: "Hero" })).toEqual({
      success: false,
      error: "Invalid tag.",
    });
    expect(await renameLibraryTagAction({ tagId: TAG, name: "" })).toMatchObject({
      success: false,
    });
    expect(await deleteLibraryTagAction({ tagId: "bad" })).toEqual({
      success: false,
      error: "Invalid tag.",
    });
  });

  it("creates tags, revalidates affected pages, and maps conflicts without logging content", async () => {
    mockCreateTag.mockRejectedValueOnce(serviceError(409, '{"error":"tag_name_conflict secret-marker"}'));
    expect(await createLibraryTagAction({ name: "secret-marker" })).toEqual({
      success: false,
      error: "A tag with that name already exists.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();

    mockCreateTag.mockResolvedValueOnce(tag({ name: "secret-marker" }));
    expect(await createLibraryTagAction({ name: "secret-marker" })).toEqual({
      success: true,
      data: tag({ name: "secret-marker" }),
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/asset/[id]", "page");

    mockCreateTag.mockRejectedValueOnce(new Error("secret-marker"));
    expect(await createLibraryTagAction({ name: "secret-marker" })).toEqual({
      success: false,
      error: "Failed to create the tag.",
    });
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
  });

  it("renames tags and reconciles an ambiguous timeout via the tag read", async () => {
    mockRenameTag.mockResolvedValueOnce(tag({ name: "Renamed" }));
    expect(await renameLibraryTagAction({ tagId: TAG, name: "Renamed" })).toEqual({
      success: true,
      data: tag({ name: "Renamed" }),
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");

    mockRenameTag.mockRejectedValueOnce(serviceError(0, "timeout", true));
    mockGetTag.mockResolvedValueOnce(tag({ name: "Renamed" }));
    expect(await renameLibraryTagAction({ tagId: TAG, name: "Renamed" })).toEqual({
      success: true,
      data: tag({ name: "Renamed" }),
    });

    mockRenameTag.mockRejectedValueOnce(serviceError(0, "timeout", true));
    mockGetTag.mockResolvedValueOnce(tag({ name: "Old" }));
    expect(await renameLibraryTagAction({ tagId: TAG, name: "Renamed" })).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockRenameTag.mockRejectedValueOnce(serviceError(404, '{"error":"tag_not_found"}'));
    mockGetTag.mockResolvedValueOnce(null);
    expect(await renameLibraryTagAction({ tagId: TAG, name: "Renamed" })).toEqual({
      success: false,
      error: "That tag no longer exists.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
  });

  it("deletes tags, maps timeout, and avoids logging expected failures", async () => {
    mockDeleteTag.mockResolvedValueOnce();
    expect(await deleteLibraryTagAction({ tagId: TAG })).toEqual({ success: true });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");

    mockDeleteTag.mockRejectedValueOnce(serviceError(0, "timeout", true));
    expect(await deleteLibraryTagAction({ tagId: TAG })).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockDeleteTag.mockRejectedValueOnce(serviceError(500, "secret-marker"));
    expect(await deleteLibraryTagAction({ tagId: TAG })).toEqual({
      success: false,
      error: "Failed to delete the tag.",
    });
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
  });
});

describe("setLibraryItemTagsAction", () => {
  it("rejects unauthorized, malformed, and over-limit tag selections", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await setLibraryItemTagsAction({ mediaId: HASH, tagIds: [] })).toEqual({
      success: false,
      error: "Unauthorized.",
    });

    mockIsAdmin.mockResolvedValue(true);
    expect(await setLibraryItemTagsAction({ mediaId: "bad", tagIds: [] })).toEqual({
      success: false,
      error: "Invalid media item.",
    });
    expect(await setLibraryItemTagsAction({ mediaId: HASH, tagIds: "bad" as never })).toEqual({
      success: false,
      error: "The tag selection is invalid.",
    });
    expect(await setLibraryItemTagsAction({ mediaId: HASH, tagIds: ["bad"] })).toEqual({
      success: false,
      error: "One of the selected tags is invalid or no longer available.",
    });
    expect(
      await setLibraryItemTagsAction({
        mediaId: HASH,
        tagIds: Array.from({ length: 33 }, (_, index) =>
          index.toString(16).padStart(64, "0"),
        ),
      }),
    ).toEqual({
      success: false,
      error: "A reference can have at most 32 tags.",
    });
    expect(mockReplaceTags).not.toHaveBeenCalled();
  });

  it("dedupes tag ids, replaces reference tags, and revalidates media pages", async () => {
    mockReplaceTags.mockResolvedValueOnce(
      referenceResponse([TAG, OTHER_TAG]),
    );
    expect(
      await setLibraryItemTagsAction({ mediaId: HASH, tagIds: [TAG, TAG, OTHER_TAG] }),
    ).toEqual({
      success: true,
      data: {
        tags: [
          { id: TAG, name: "Tag 0" },
          { id: OTHER_TAG, name: "Tag 1" },
        ],
      },
    });
    expect(mockReplaceTags).toHaveBeenCalledWith(HASH, [TAG, OTHER_TAG]);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/asset/[id]", "page");
  });

  it("maps expected errors, ambiguous timeouts, and logs failures without content markers", async () => {
    mockReplaceTags.mockRejectedValueOnce(
      serviceError(400, '{"error":"invalid_tag_id secret-marker"}'),
    );
    expect(
      await setLibraryItemTagsAction({ mediaId: HASH, tagIds: [TAG] }),
    ).toEqual({
      success: false,
      error: "One of the selected tags is invalid or no longer available.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockReplaceTags.mockRejectedValueOnce(serviceError(0, "timeout", true));
    expect(
      await setLibraryItemTagsAction({ mediaId: HASH, tagIds: [TAG] }),
    ).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockReplaceTags.mockRejectedValueOnce(serviceError(500, "secret-marker"));
    expect(
      await setLibraryItemTagsAction({ mediaId: HASH, tagIds: [TAG] }),
    ).toEqual({
      success: false,
      error: "Failed to update the library item tags.",
    });
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("MEDIA_API_TOKEN");
  });
});
