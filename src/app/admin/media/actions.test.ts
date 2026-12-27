import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  setBackground: vi.fn(),
}));
vi.mock("@/lib/media-library", () => ({
  getLibraryTag: vi.fn(),
  libraryReferenceKey: (assetId: string) => `library:${assetId}`,
  listLibraryPage: vi.fn(),
  listLibraryTags: vi.fn(),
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
  return {
    MediaServiceError,
    mediaServiceErrorCode,
    MEDIA_READ_TIMEOUT_MS: 3000,
    mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
    getMediaAsset: vi.fn(),
    getMediaReference: vi.fn(),
    putMediaReference: vi.fn(),
    getMediaSettings: vi.fn(),
    updateMediaSettings: vi.fn(),
  };
});
vi.mock("@/lib/observability", () => ({ logServerFailure: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import {
  getLibraryTag,
  listLibraryPage,
  listLibraryTags,
} from "@/lib/media-library";
import {
  getMediaAsset,
  getMediaReference,
  getMediaSettings,
  MediaServiceError,
  mediaReferenceNamespace,
  putMediaReference,
  updateMediaSettings,
  type MediaMetadata,
} from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import {
  browseMediaPickerAction,
  clearBackground,
  listMediaPickerTagsAction,
  reconcileMediaPickerUploadAction,
  saveMediaSettings,
  selectMediaPickerAction,
} from "./actions";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const TAG = "c".repeat(64);
const mockIsAdmin = vi.mocked(isAdmin);
const mockSetBackground = vi.mocked(setBackground);
const mockGetSettings = vi.mocked(getMediaSettings);
const mockUpdateSettings = vi.mocked(updateMediaSettings);
const mockGetAsset = vi.mocked(getMediaAsset);
const mockGetReference = vi.mocked(getMediaReference);
const mockPutReference = vi.mocked(putMediaReference);
const mockNamespace = vi.mocked(mediaReferenceNamespace);
const mockListPage = vi.mocked(listLibraryPage);
const mockListTags = vi.mocked(listLibraryTags);
const mockGetTag = vi.mocked(getLibraryTag);
const mockLogFailure = vi.mocked(logServerFailure);
const mockRevalidate = vi.mocked(revalidatePath);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

function asset(overrides: Record<string, unknown> = {}): MediaMetadata {
  return {
    id: HASH,
    blobId: "e".repeat(64),
    originalName: "photo.png",
    mime: "image/png",
    ext: "png",
    size: 10,
    width: 100,
    height: 50,
    kind: "image",
    visibility: "private",
    createdAt: "",
    referenced: true,
    referencedAt: "",
    unreferencedAt: null,
    ...overrides,
  } as MediaMetadata;
}

function reference(
  key: string,
  assetId = HASH,
  options: {
    assetOverrides?: Record<string, unknown>;
    tags?: Array<{ id: string; name: string }>;
  } = {},
) {
  const item = asset({ id: assetId, ...options.assetOverrides });
  return {
    ref: {
      namespace: "web-starter-app",
      key,
      assetId,
      payload: {},
      tags: options.tags ?? [],
      createdAt: "",
      updatedAt: "",
    },
    asset: item,
  };
}

function tag(overrides: Record<string, unknown> = {}) {
  return {
    id: TAG,
    namespace: "web-starter-app",
    name: "Hero",
    referenceCount: 2,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

function serviceError(status: number, body: string, timedOut = false): MediaServiceError {
  return new MediaServiceError(status, body, { timedOut });
}

function libraryItem(overrides: Record<string, unknown> = {}) {
  return {
    key: `library:${HASH}`,
    mediaId: HASH,
    originalName: "photo.png",
    ext: "png",
    mime: "image/png",
    kind: "image" as const,
    visibility: "private" as const,
    tags: [{ id: TAG, name: "Hero" }],
    width: 100,
    height: 50,
    createdAt: "",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockNamespace.mockReturnValue("web-starter-app");
});

describe("background and settings actions", () => {
  it("rejects unauthorized callers for every action", async () => {
    mockIsAdmin.mockResolvedValue(false);
    const unauthorized = { success: false, error: "Unauthorized." };
    expect(await clearBackground(null, formData({ target: "home" }))).toEqual(unauthorized);
    expect(await saveMediaSettings(null, formData({ setting_rate_limit_public: "1" }))).toEqual(
      unauthorized,
    );
    expect(await browseMediaPickerAction({ target: "home" })).toEqual(unauthorized);
    expect(await listMediaPickerTagsAction({})).toEqual(unauthorized);
    expect(
      await selectMediaPickerAction({ assetId: HASH, target: "home" }),
    ).toEqual(unauthorized);
    expect(
      await reconcileMediaPickerUploadAction({ assetId: HASH, target: "home" }),
    ).toEqual(unauthorized);
    expect(mockSetBackground).not.toHaveBeenCalled();
    expect(mockUpdateSettings).not.toHaveBeenCalled();
    expect(mockListPage).not.toHaveBeenCalled();
    expect(mockGetAsset).not.toHaveBeenCalled();
  });

  it("clears the requested background", async () => {
    expect(await clearBackground(null, formData({ target: "admin" }))).toEqual({ success: true });
    expect(mockSetBackground).toHaveBeenCalledWith(ADMIN_BACKGROUND_KEY, null);
  });

  it("rejects an invalid background target", async () => {
    expect(await clearBackground(null, formData({ target: "other" }))).toEqual({
      success: false,
      error: "Invalid background target.",
    });
    expect(mockSetBackground).not.toHaveBeenCalled();
  });

  it("rejects the whole media batch when any field is invalid", async () => {
    expect(
      await saveMediaSettings(
        null,
        formData({ setting_rate_limit_public: "500", setting_max_upload_mb: "not-a-number" }),
      ),
    ).toEqual({ success: false, error: "Invalid value for: max_upload_mb." });
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  it("forwards numeric media settings and surfaces service errors", async () => {
    mockUpdateSettings.mockResolvedValue({ settings: {} });
    expect(
      await saveMediaSettings(
        null,
        formData({ setting_rate_limit_public: "500", ignored: "x" }),
      ),
    ).toEqual({ success: true });
    expect(mockUpdateSettings).toHaveBeenCalledWith({ rate_limit_public: 500 });

    mockUpdateSettings.mockRejectedValue(new Error("media down"));
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({ success: false, error: "Failed to update media settings." });
  });

  it("treats a timed-out settings write as success when the read matches", async () => {
    mockUpdateSettings.mockRejectedValue(serviceError(0, "media service timeout", true));
    mockGetSettings.mockResolvedValue({
      settings: { rate_limit_public: 500 },
      definitions: [],
      variants: [],
    });
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({ success: true });
  });

  it("reports an ambiguous timeout when the settings read does not match", async () => {
    mockUpdateSettings.mockRejectedValue(serviceError(0, "media service timeout", true));
    mockGetSettings.mockResolvedValue({
      settings: { rate_limit_public: 100 },
      definitions: [],
      variants: [],
    });
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
  });
});

describe("browseMediaPickerAction", () => {
  it("validates target, query, kinds, pagination, and tag filter before listing", async () => {
    expect(await browseMediaPickerAction({ target: "other" as never })).toEqual({
      success: false,
      error: "Invalid media picker target.",
    });
    expect(await browseMediaPickerAction({ target: "home", q: 7 as never })).toEqual({
      success: false,
      error: "Enter a search query of at most 128 characters without control characters.",
    });
    expect(await browseMediaPickerAction({ target: "home", kinds: [] })).toEqual({
      success: false,
      error: "Select at least one valid media kind.",
    });
    expect(await browseMediaPickerAction({ target: "home", kinds: ["audio"] })).toEqual({
      success: false,
      error: "Select at least one valid media kind.",
    });
    expect(await browseMediaPickerAction({ target: "home", limit: 0 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    expect(await browseMediaPickerAction({ target: "home", offset: -1 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    expect(
      await browseMediaPickerAction({ target: "home", tag: "bad" }),
    ).toEqual({
      success: false,
      error: "The selected tag filter is invalid.",
    });
    mockGetTag.mockResolvedValueOnce(null);
    expect(
      await browseMediaPickerAction({ target: "home", tag: TAG }),
    ).toEqual({
      success: false,
      error: "The selected tag is no longer available.",
    });
    expect(mockListPage).not.toHaveBeenCalled();
  });

  it("derives target visibility, bounds kinds, and maps browse items", async () => {
    mockGetTag.mockResolvedValueOnce(tag());
    mockListPage.mockResolvedValueOnce({
      items: [libraryItem({ visibility: "public" })],
      total: 5,
      limit: 12,
      offset: 12,
    });
    expect(
      await browseMediaPickerAction({
        target: "home",
        q: "hero",
        tag: TAG,
        kinds: ["video", "image", "video"],
        offset: 12,
      }),
    ).toEqual({
      success: true,
      data: {
        items: [
          {
            key: `library:${HASH}`,
            assetId: HASH,
            originalName: "photo.png",
            kind: "image",
            visibility: "public",
            tags: [{ id: TAG, name: "Hero" }],
          },
        ],
        total: 5,
        limit: 12,
        offset: 12,
      },
    });
    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "public",
      kinds: ["video", "image"],
      limit: 12,
      offset: 12,
      q: "hero",
      tag: TAG,
    });

    mockListPage.mockResolvedValueOnce({ items: [], total: 0, limit: 12, offset: 0 });
    await browseMediaPickerAction({ target: "admin" });
    expect(mockListPage).toHaveBeenLastCalledWith({
      visibility: "private",
      kinds: ["image", "video"],
      limit: 12,
      offset: 0,
    });
  });

  it("maps expected errors without logging and hides content markers on failures", async () => {
    mockListPage.mockRejectedValueOnce(
      serviceError(400, '{"error":"invalid_query secret-marker"}'),
    );
    expect(await browseMediaPickerAction({ target: "home", q: "secret-marker" })).toEqual({
      success: false,
      error: "Enter a search query of at most 128 characters without control characters.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockListPage.mockRejectedValueOnce(serviceError(500, '{"error":"boom secret-marker"}'));
    expect(await browseMediaPickerAction({ target: "home", q: "secret-marker" })).toEqual({
      success: false,
      error: "Could not load media items.",
    });
    expect(mockLogFailure).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("MEDIA_API_TOKEN");
  });
});

describe("listMediaPickerTagsAction", () => {
  it("validates bounds and returns bounded tag options with namespace-wide counts", async () => {
    expect(await listMediaPickerTagsAction({ limit: 0 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    expect(await listMediaPickerTagsAction({ offset: 1.5 })).toEqual({
      success: false,
      error: "Invalid pagination.",
    });
    mockListTags.mockResolvedValue({
      items: [tag()],
      total: 3,
      limit: 20,
      offset: 20,
    });
    expect(
      await listMediaPickerTagsAction({ q: "he", limit: 20, offset: 20 }),
    ).toEqual({
      success: true,
      data: {
        items: [{ id: TAG, name: "Hero", referenceCount: 2 }],
        total: 3,
        limit: 20,
        offset: 20,
      },
    });
    expect(mockListTags).toHaveBeenCalledWith({ limit: 20, offset: 20, q: "he" });
  });
});

describe("selectMediaPickerAction", () => {
  it("validates inputs and rejects wrong visibility, kind, or missing library references", async () => {
    expect(await selectMediaPickerAction(null as never)).toEqual({
      success: false,
      error: "Invalid media picker request.",
    });
    expect(await selectMediaPickerAction({ assetId: HASH, target: "other" as never })).toEqual({
      success: false,
      error: "Invalid media picker target.",
    });
    expect(await selectMediaPickerAction({ assetId: "bad", target: "home" })).toEqual({
      success: false,
      error: "Invalid media item.",
    });

    mockGetAsset.mockResolvedValueOnce(asset({ visibility: "private" }));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: false,
      error: "The media asset does not match this target.",
    });
    mockGetAsset.mockResolvedValueOnce(asset({ kind: "audio" }));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "admin" })).toEqual({
      success: false,
      error: "The media asset does not match this target.",
    });
    mockGetAsset.mockRejectedValueOnce(serviceError(404, '{"error":"asset_not_found"}'));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: false,
      error: "That media asset no longer exists.",
    });

    mockGetAsset.mockResolvedValueOnce(asset({ visibility: "public" }));
    mockGetReference.mockRejectedValueOnce(serviceError(404, '{"error":"reference_not_found"}'));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: false,
      error: "That library item is no longer available.",
    });

    mockGetAsset.mockResolvedValueOnce(asset({ visibility: "public" }));
    mockGetReference.mockResolvedValueOnce(
      reference(`library:${HASH}`, OTHER, { assetOverrides: { visibility: "public" } }),
    );
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: false,
      error: "That library item is no longer available.",
    });
    expect(mockPutReference).not.toHaveBeenCalled();
  });

  it("writes the target reference with empty tags and revalidates all affected pages", async () => {
    mockGetAsset.mockResolvedValue(asset({ visibility: "public" }));
    mockGetReference.mockResolvedValue(
      reference(`library:${HASH}`, HASH, { assetOverrides: { visibility: "public" } }),
    );
    mockPutReference.mockResolvedValue(
      reference("home_background", HASH, { assetOverrides: { visibility: "public" } }),
    );
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: true,
      data: { key: "home_background", assetId: HASH },
    });
    expect(mockPutReference).toHaveBeenCalledWith(
      "web-starter-app",
      "home_background",
      HASH,
      {},
      [],
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    expect(mockRevalidate).toHaveBeenCalledWith("/");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin");
  });

  it("reconciles a timed-out target write only when the target points at the intended asset", async () => {
    mockGetAsset.mockResolvedValue(asset({ visibility: "private" }));
    mockGetReference
      .mockResolvedValueOnce(
        reference(`library:${HASH}`, HASH, { assetOverrides: { visibility: "private" } }),
      )
      .mockResolvedValueOnce(
        reference("admin_background", HASH, { assetOverrides: { visibility: "private" } }),
      );
    mockPutReference.mockRejectedValueOnce(serviceError(0, "timeout", true));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "admin" })).toEqual({
      success: true,
      data: { key: "admin_background", assetId: HASH },
    });
    expect(mockLogFailure).not.toHaveBeenCalled();

    mockGetAsset.mockResolvedValue(asset({ visibility: "private" }));
    mockGetReference
      .mockResolvedValueOnce(
        reference(`library:${HASH}`, HASH, { assetOverrides: { visibility: "private" } }),
      )
      .mockResolvedValueOnce(
        reference("admin_background", OTHER, { assetOverrides: { visibility: "private" } }),
      );
    mockPutReference.mockRejectedValueOnce(serviceError(0, "timeout", true));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "admin" })).toEqual({
      success: false,
      error: "The media service timed out. The selection may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
  });

  it("logs safe metadata for unexpected selection failures without leaking raw bodies", async () => {
    mockGetAsset.mockResolvedValue(asset({ visibility: "public" }));
    mockGetReference.mockResolvedValue(
      reference(`library:${HASH}`, HASH, { assetOverrides: { visibility: "public" } }),
    );
    mockPutReference.mockRejectedValueOnce(serviceError(500, '{"error":"boom secret-marker"}'));
    expect(await selectMediaPickerAction({ assetId: HASH, target: "home" })).toEqual({
      success: false,
      error: "Could not select the media item.",
    });
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
  });
});

describe("reconcileMediaPickerUploadAction", () => {
  it("validates inputs before reading references", async () => {
    expect(await reconcileMediaPickerUploadAction(null as never)).toEqual({
      success: false,
      error: "Invalid media picker request.",
    });
    expect(
      await reconcileMediaPickerUploadAction({ assetId: HASH, target: "other" as never }),
    ).toEqual({ success: false, error: "Invalid media picker target." });
    expect(
      await reconcileMediaPickerUploadAction({ assetId: "bad", target: "home" }),
    ).toEqual({ success: false, error: "Invalid media item." });
    expect(
      await reconcileMediaPickerUploadAction({
        assetId: HASH,
        target: "home",
        tagIds: ["bad"],
      }),
    ).toEqual({ success: false, error: "The tag selection is invalid." });
    expect(mockGetReference).not.toHaveBeenCalled();
  });

  it("reports success only when target and library references match asset, visibility, kind, and tags", async () => {
    mockGetReference.mockImplementation(async (_namespace, key) =>
      key === "home_background"
        ? reference(key, HASH, { assetOverrides: { visibility: "public" } })
        : reference(key, HASH, {
            assetOverrides: { visibility: "public" },
            tags: [{ id: TAG, name: "Hero" }],
          }),
    );
    expect(
      await reconcileMediaPickerUploadAction({
        assetId: HASH,
        target: "home",
        tagIds: [TAG, TAG],
      }),
    ).toEqual({
      success: true,
      data: {
        assetId: HASH,
        target: "home",
        key: "home_background",
        libraryKey: `library:${HASH}`,
      },
    });
    expect(mockPutReference).not.toHaveBeenCalled();
  });

  it("reports failure for missing, mismatched, or differently tagged references", async () => {
    const cases = [
      async (_ns: string, key: string) =>
        key === "home_background"
          ? reference(key, HASH, { assetOverrides: { visibility: "public" } })
          : reference(key, OTHER, { assetOverrides: { visibility: "public" } }),
      async (_ns: string, key: string) =>
        key === "home_background"
          ? reference(key, HASH, { assetOverrides: { visibility: "private" } })
          : reference(key, HASH, {
              assetOverrides: { visibility: "public" },
              tags: [{ id: TAG, name: "Hero" }],
            }),
      async (_ns: string, key: string) =>
        key === "home_background"
          ? reference(key, HASH, { assetOverrides: { visibility: "public" } })
          : reference(key, HASH, {
              assetOverrides: { visibility: "public" },
              tags: [],
            }),
    ];
    for (const implementation of cases) {
      mockGetReference.mockImplementation(implementation as never);
      expect(
        await reconcileMediaPickerUploadAction({
          assetId: HASH,
          target: "home",
          tagIds: [TAG],
        }),
      ).toEqual({
        success: false,
        error: "The upload could not be confirmed. Refresh to check before retrying.",
      });
    }
    mockGetReference.mockRejectedValue(serviceError(404, '{"error":"reference_not_found"}'));
    expect(
      await reconcileMediaPickerUploadAction({ assetId: HASH, target: "home" }),
    ).toEqual({
      success: false,
      error: "The upload could not be confirmed. Refresh to check before retrying.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
  });

  it("logs only safe metadata when reconciliation reads fail", async () => {
    mockGetReference.mockRejectedValue(serviceError(500, '{"error":"secret-marker"}'));
    expect(
      await reconcileMediaPickerUploadAction({ assetId: HASH, target: "admin", tagIds: [] }),
    ).toEqual({
      success: false,
      error: "The upload could not be confirmed. Refresh to check before retrying.",
    });
    expect(mockLogFailure).toHaveBeenCalled();
    expect(JSON.stringify(mockLogFailure.mock.calls)).not.toContain("secret-marker");
  });
});
