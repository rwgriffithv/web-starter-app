import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getSessionToken: vi.fn() }));
vi.mock("@/lib/media-library", () => ({
  listLibraryPage: vi.fn(),
  listLibraryTags: vi.fn(),
  getLibraryTag: vi.fn(),
  getLibraryManifests: vi.fn(),
}));
vi.mock("@/lib/private-media", () => ({
  privateLibraryAccess: vi.fn(),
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
vi.mock("@/components/library-uploader", () => ({
  LibraryUploader: ({
    visibility,
    maxParallel,
  }: {
    visibility?: string;
    maxParallel?: number;
  }) => (
    <div
      data-testid="library-uploader"
      data-visibility={visibility ?? "private"}
      data-max-parallel={String(maxParallel)}
    />
  ),
}));
vi.mock("@/components/media-tag-editor", () => ({
  MediaTagEditor: ({
    initialTotal,
    unavailable,
  }: {
    initialTotal: number;
    unavailable?: boolean;
  }) => (
    <div
      data-testid="media-tag-editor"
      data-total={String(initialTotal)}
      data-unavailable={String(Boolean(unavailable))}
    />
  ),
  MediaTagFilter: ({
    visibility,
    selectedTagId,
    unavailable,
  }: {
    visibility: string;
    selectedTagId: string;
    unavailable?: boolean;
  }) => (
    <div
      data-testid="media-tag-filter"
      data-visibility={visibility}
      data-selected={selectedTagId}
      data-unavailable={String(Boolean(unavailable))}
    />
  ),
  MediaTagAssignment: ({
    assignedTags,
  }: {
    assignedTags: Array<{ id: string; name: string }>;
  }) => (
    <div data-testid="media-tag-assignment">
      {assignedTags.map((tag) => tag.name).join(", ")}
    </div>
  ),
}));
vi.mock("@/components/use-media-derivative-poll", () => ({
  useMediaDerivativePoll: vi.fn(),
}));
vi.mock("./actions", () => ({
  deleteLibraryItemAction: vi.fn(async () => ({ success: true })),
}));

import { getSessionToken } from "@/lib/auth";
import {
  getLibraryManifests,
  getLibraryTag,
  listLibraryPage,
  listLibraryTags,
} from "@/lib/media-library";
import {
  MediaServiceError,
  type MediaManifest,
} from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import { privateLibraryAccess } from "@/lib/private-media";
import {
  TEST_ASSET_ID,
  testAudioManifest,
  testImageManifest,
  testVideoManifest,
} from "@/test/media-fixtures";
import AdminMediaLibraryPage from "./page";

const OTHER = "b".repeat(64);
const VIDEO = "c".repeat(64);
const TAG = "d".repeat(64);
const mockToken = vi.mocked(getSessionToken);
const mockListPage = vi.mocked(listLibraryPage);
const mockListTags = vi.mocked(listLibraryTags);
const mockGetTag = vi.mocked(getLibraryTag);
const mockManifests = vi.mocked(getLibraryManifests);
const mockAccess = vi.mocked(privateLibraryAccess);
const mockLogFailure = vi.mocked(logServerFailure);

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

function item(
  mediaId: string,
  originalName: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    key: `library:${mediaId}`,
    mediaId,
    originalName,
    ext: "bin",
    mime: "application/octet-stream",
    kind: "image" as const,
    visibility: "private" as const,
    tags: [] as Array<{ id: string; name: string }>,
    width: 100,
    height: 50,
    createdAt: "",
    ...overrides,
  };
}

function tagPage(items = [tag()], total = 1) {
  return { items, total, limit: 20, offset: 0 };
}

function page(items: ReturnType<typeof item>[], total = items.length, offset = 0) {
  return { items, total, limit: 24, offset };
}

function renderPage(searchParams: Record<string, string> = {}) {
  return AdminMediaLibraryPage({ searchParams: Promise.resolve(searchParams) });
}

describe("AdminMediaLibraryPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MEDIA_UPLOAD_MAX_PARALLEL;
    mockToken.mockResolvedValue("session");
    mockListPage.mockResolvedValue(page([]));
    mockListTags.mockResolvedValue(tagPage());
    mockManifests.mockResolvedValue(new Map());
    mockAccess.mockResolvedValue({
      capability: "shared",
      fileUrl: (mediaId, file) => `/media/private/${mediaId}/${file}?cap=shared`,
    });
  });

  afterEach(() => {
    delete process.env.MEDIA_UPLOAD_MAX_PARALLEL;
  });

  it("defaults to the Private tab and renders manifest-driven cards with one namespace capability", async () => {
    mockListPage.mockResolvedValue(
      page([
        item(TEST_ASSET_ID, "photo.png", {
          tags: [{ id: TAG, name: "Hero" }],
        }),
        item(VIDEO, "clip.mp4"),
        item(OTHER, "track.mp3"),
      ]),
    );
    const manifests = new Map<string, MediaManifest>([
      [TEST_ASSET_ID, testImageManifest()],
      [VIDEO, testVideoManifest({ av1: "pending", h264: "ready" })],
      [OTHER, testAudioManifest()],
    ]);
    mockManifests.mockResolvedValue(manifests);
    const { container, getByRole, getAllByRole, getByTestId } = render(
      await renderPage(),
    );

    const uploader = getByTestId("library-uploader");
    expect(uploader.getAttribute("data-max-parallel")).toBe("3");
    expect(uploader.getAttribute("data-visibility")).toBe("private");
    expect(getByTestId("media-tag-editor").getAttribute("data-total")).toBe("1");
    expect(getByTestId("media-tag-filter").getAttribute("data-visibility")).toBe("private");
    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "private",
      limit: 24,
      offset: 0,
    });
    expect(mockAccess).toHaveBeenCalledTimes(1);

    const tabs = getByRole("navigation", { name: "Library visibility" });
    expect(tabs.querySelector('[aria-current="page"]')?.textContent).toBe("Private");
    const cards = container.querySelectorAll(".media-library-card");
    expect(cards).toHaveLength(3);
    expect(getAllByRole("button", { name: "Delete" })).toHaveLength(3);
    expect(cards[0]?.querySelectorAll("picture source")).toHaveLength(2);
    expect(cards[0]?.querySelector("picture")?.classList.contains("media-library-picture")).toBe(
      true,
    );
    const video = container.querySelector("video");
    expect(video?.getAttribute("poster")).toContain("poster.jpg?cap=shared");
    expect(Array.from(video?.querySelectorAll("source") ?? []).map((s) => s.getAttribute("type"))).toEqual([
      "video/mp4",
    ]);
    expect(cards[1]?.querySelector(".media-status")).toBeNull();
    expect(cards[1]?.querySelector(".badge")?.textContent).toBe("Optimizing");
    const audio = container.querySelector("audio");
    expect(Array.from(audio?.querySelectorAll("source") ?? []).map((s) => s.getAttribute("type"))).toEqual([
      "audio/ogg",
      "audio/mp4",
    ]);
    expect(container.innerHTML).toContain("cap=shared");
    expect(getByRole("link", { name: "photo.png" }).getAttribute("href")).toBe(
      `/admin/media/asset/${TEST_ASSET_ID}`,
    );
    expect(cards[0]?.textContent).toContain("Hero");
    expect(cards[0]?.textContent).toContain("Private");
  });

  it("renders Public tab entries with public URLs, public uploader, and no private capability", async () => {
    mockListPage.mockResolvedValue(
      page([item(TEST_ASSET_ID, "photo.png", { visibility: "public" })]),
    );
    mockManifests.mockResolvedValue(
      new Map([[TEST_ASSET_ID, testImageManifest()]]),
    );
    const { container, getByTestId, getByRole } = render(
      await renderPage({ visibility: "public" }),
    );

    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "public",
      limit: 24,
      offset: 0,
    });
    expect(mockAccess).not.toHaveBeenCalled();
    expect(getByTestId("library-uploader").getAttribute("data-visibility")).toBe("public");
    expect(getByTestId("media-tag-filter").getAttribute("data-visibility")).toBe("public");
    expect(
      getByRole("navigation", { name: "Library visibility" }).querySelector(
        '[aria-current="page"]',
      )?.textContent,
    ).toBe("Public");
    const img = container.querySelector("picture img");
    expect(img?.getAttribute("src")).toMatch(
      new RegExp(`^/media/public/${TEST_ASSET_ID}/`),
    );
    expect(container.innerHTML).not.toContain("cap=shared");
    expect(container.textContent).toContain("Public");
  });

  it("preserves filters across tab links and resets pagination", async () => {
    mockListTags.mockResolvedValue(tagPage([tag()], 1));
    mockGetTag.mockResolvedValue(tag());
    const { getByRole, container } = render(
      await renderPage({
        visibility: "public",
        q: "hero",
        tag: TAG,
        offset: "24",
      }),
    );

    const nav = getByRole("navigation", { name: "Library visibility" });
    const links = Array.from(nav.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual(["Private", "Public"]);
    expect(links[0]?.getAttribute("href")).toBe(`/admin/media/library?q=hero&tag=${TAG}`);
    expect(links[1]?.getAttribute("href")).toBe(
      `/admin/media/library?visibility=public&q=hero&tag=${TAG}`,
    );
    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "public",
      limit: 24,
      offset: 24,
      q: "hero",
      tag: TAG,
    });
    expect(
      Array.from(
        container.querySelectorAll('a[href="/admin/media/library?visibility=public"]'),
      ).length,
    ).toBeGreaterThan(0);
    expect(container.querySelector('input[name="q"]')?.getAttribute("value")).toBe(
      "hero",
    );
    expect(container.querySelector('input[name="visibility"]')?.getAttribute("value")).toBe(
      "public",
    );
    expect(container.querySelector('input[name="tag"]')?.getAttribute("value")).toBe(TAG);
    expect(container.textContent).toContain("Active tag filter");
    expect(container.textContent).toContain("Hero");
  });

  it.each([
    ["malformed tag", { tag: "not-a-tag" }],
    ["deleted/unknown tag", { tag: TAG }],
  ])("renders an explicit unavailable-filter state for a %s", async (_label, params) => {
    if (params.tag === TAG) mockGetTag.mockResolvedValue(null);
    const { getByRole, queryByRole, container } = render(await renderPage(params));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "selected tag filter is unavailable",
    );
    expect(getByRole("link", { name: "Clear tag filter" }).getAttribute("href")).toBe(
      "/admin/media/library",
    );
    expect(queryByRole("navigation", { name: "Library pagination" })).toBeNull();
    expect(container.querySelector(".media-library-grid")).toBeNull();
    expect(mockListPage).not.toHaveBeenCalled();
  });

  it("shows distinct empty, filtered-empty, and past-end states", async () => {
    const privateEmpty = render(await renderPage());
    expect(
      privateEmpty.getByText(/No private library entries yet/),
    ).toBeInTheDocument();
    privateEmpty.unmount();

    mockListPage.mockResolvedValue(page([]));
    const filtered = render(
      await renderPage({ visibility: "public", q: "missing" }),
    );
    expect(filtered.getByText(/No matches for the active filters/)).toBeInTheDocument();
    expect(filtered.getAllByRole("link", { name: "Clear filters" })).toHaveLength(2);
    filtered.unmount();

    mockListPage.mockResolvedValue(page([], 30, 24));
    const pastEnd = render(await renderPage({ offset: "24" }));
    expect(pastEnd.getByText(/No library entries are available at offset 24/)).toBeInTheDocument();
    expect(pastEnd.getByRole("link", { name: "Back to first page" }).getAttribute("href")).toBe(
      "/admin/media/library",
    );
  });

  it("renders bounded pagination links using the applied offset and total", async () => {
    mockListPage.mockResolvedValue(
      page([item(TEST_ASSET_ID, "photo.png")], 30, 0),
    );
    mockManifests.mockResolvedValue(
      new Map([[TEST_ASSET_ID, testImageManifest()]]),
    );
    const { getByRole, container } = render(await renderPage());
    const nav = getByRole("navigation", { name: "Library pagination" });
    expect(nav.textContent).toContain("Showing 1–1 of 30 private library entries");
    expect(nav.querySelector('a[href="/admin/media/library?offset=24"]')).not.toBeNull();
    expect(nav.querySelector('[aria-disabled="true"]')?.textContent).toBe("Previous");
    expect(container.querySelector(".media-library-grid")).not.toBeNull();
  });

  it("handles invalid search queries and service failures locally", async () => {
    mockListPage.mockRejectedValueOnce(
      new MediaServiceError(400, '{"error":"invalid_query"}'),
    );
    const invalid = render(await renderPage({ q: "bad" }));
    expect(invalid.getByRole("alert").textContent).toContain("search query is invalid");
    expect(
      invalid.getByRole("alert").querySelector("a")?.getAttribute("href"),
    ).toBe("/admin/media/library");
    expect(mockLogFailure).not.toHaveBeenCalled();
    invalid.unmount();

    mockListPage.mockRejectedValueOnce(new Error("media down"));
    const failed = render(await renderPage());
    expect(failed.getByRole("alert").textContent).toContain(
      "media library is unavailable",
    );
    expect(mockLogFailure).toHaveBeenCalled();
  });

  it("renders local unavailable tag controls and unavailable cards on missing data", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockListTags.mockRejectedValueOnce(new Error("tags down"));
    mockListPage.mockResolvedValueOnce(page([item(TEST_ASSET_ID, "photo.png")]));
    mockManifests.mockResolvedValueOnce(new Map());
    const { getByTestId, getByText } = render(await renderPage());
    expect(getByTestId("media-tag-editor").getAttribute("data-unavailable")).toBe("true");
    expect(getByTestId("media-tag-filter").getAttribute("data-unavailable")).toBe("true");
    expect(getByText("Media unavailable")).toBeInTheDocument();
    warn.mockRestore();
  });

  it("treats a tag read failure as an unavailable filter state", async () => {
    mockGetTag.mockRejectedValueOnce(new Error("tag read down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { getByRole } = render(await renderPage({ tag: TAG }));
    expect(getByRole("alert").textContent).toContain("selected tag filter is unavailable");
    expect(mockListPage).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("passes configured upload parallelism and visibility to the uploader", async () => {
    process.env.MEDIA_UPLOAD_MAX_PARALLEL = "5";
    mockListPage.mockResolvedValue(page([]));
    const { getByTestId } = render(await renderPage({ visibility: "public" }));
    expect(getByTestId("library-uploader").getAttribute("data-max-parallel")).toBe("5");
    expect(getByTestId("library-uploader").getAttribute("data-visibility")).toBe("public");
  });
});
