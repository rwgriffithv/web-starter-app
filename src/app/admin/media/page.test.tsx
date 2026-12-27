import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getSessionToken: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  getBackground: vi.fn(),
  getBackgroundManifest: vi.fn(),
  publicBackgroundView: vi.fn(),
}));
vi.mock("@/lib/private-backgrounds", () => ({
  privateBackgroundView: vi.fn(),
}));
vi.mock("@/lib/media-client", () => ({
  getMediaSettings: vi.fn(),
}));
vi.mock("@/lib/media-library", () => ({
  listLibraryPage: vi.fn(),
  listLibraryTags: vi.fn(),
}));
vi.mock("@/components/background-uploader", () => ({
  BackgroundUploader: ({
    target,
    accept,
    initialBrowse,
    initialBrowseUnavailable,
    initialTags,
    initialTagsUnavailable,
  }: {
    target: string;
    accept: string;
    initialBrowse?: { total: number } | null;
    initialBrowseUnavailable?: boolean;
    initialTags?: { total: number } | null;
    initialTagsUnavailable?: boolean;
  }) => (
    <div
      data-testid={`uploader-${target}`}
      data-accept={accept}
      data-browse-total={String(initialBrowse?.total ?? "none")}
      data-browse-unavailable={String(Boolean(initialBrowseUnavailable))}
      data-tags-total={String(initialTags?.total ?? "none")}
      data-tags-unavailable={String(Boolean(initialTagsUnavailable))}
    />
  ),
}));
vi.mock("@/components/media-background", () => ({
  MediaBackground: ({ view, variant }: { view: { kind: string }; variant?: string }) => (
    <div data-testid="background-preview" data-kind={view.kind} data-variant={variant} />
  ),
}));
vi.mock("./media-forms", () => ({
  ClearBackgroundForm: ({ target }: { target: string }) => (
    <div data-testid={`clear-${target}`} />
  ),
  MediaSettingsForm: ({
    mediaSettings,
  }: {
    mediaSettings: { definitions: Array<{ key: string; unit?: string; label: string }> };
  }) => (
    <div data-testid="settings-form">
      {mediaSettings.definitions.map((definition) => (
        <span key={definition.key}>
          {definition.label}
          {definition.unit ? ` (${definition.unit})` : ""}
        </span>
      ))}
    </div>
  ),
}));

import { getBackground, getBackgroundManifest, publicBackgroundView } from "@/lib/backgrounds";
import { getSessionToken } from "@/lib/auth";
import { getMediaSettings } from "@/lib/media-client";
import { listLibraryPage, listLibraryTags } from "@/lib/media-library";
import { privateBackgroundView } from "@/lib/private-backgrounds";
import AdminMediaPage from "./page";

const mockToken = vi.mocked(getSessionToken);
const mockBackground = vi.mocked(getBackground);
const mockManifest = vi.mocked(getBackgroundManifest);
const mockPublicView = vi.mocked(publicBackgroundView);
const mockPrivateView = vi.mocked(privateBackgroundView);
const mockSettings = vi.mocked(getMediaSettings);
const mockListPage = vi.mocked(listLibraryPage);
const mockListTags = vi.mocked(listLibraryTags);

const TAG = "d".repeat(64);

function browsePage(visibility: "public" | "private") {
  return {
    items: [
      {
        key: `library:${"a".repeat(64)}`,
        mediaId: "a".repeat(64),
        originalName: "photo.png",
        ext: "png",
        mime: "image/png",
        kind: "image" as const,
        visibility,
        tags: [{ id: TAG, name: "Hero" }],
        width: 100,
        height: 50,
        createdAt: "",
      },
    ],
    total: 1,
    limit: 12,
    offset: 0,
  };
}

describe("AdminMediaPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockToken.mockResolvedValue("session");
    mockBackground.mockResolvedValue({ mediaId: "a".repeat(64) });
    mockManifest.mockResolvedValue(null);
    mockPublicView.mockReturnValue({ kind: "image" } as never);
    mockPrivateView.mockResolvedValue({
      mediaId: "b".repeat(64),
      view: { kind: "video" },
      urlScope: { visibility: "private", capability: "cap-token" },
    } as never);
    mockSettings.mockResolvedValue({
      settings: { video_transcode_concurrency: 1 },
      definitions: [
        {
          key: "video_transcode_concurrency",
          label: "Video transcode workers",
          default: 1,
          min: 1,
          max: 8,
          unit: "workers",
        },
      ],
      variants: [],
    });
    mockListPage.mockImplementation(async (options) => browsePage(options.visibility));
    mockListTags.mockResolvedValue({
      items: [
        {
          id: TAG,
          namespace: "web-starter-app",
          name: "Hero",
          referenceCount: 1,
          createdAt: "",
          updatedAt: "",
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
    });
  });

  it("renders picker preloads, previews, and live settings definitions", async () => {
    const { getAllByTestId, getByTestId, getByText } = render(await AdminMediaPage());
    const previews = getAllByTestId("background-preview");
    expect(previews.map((preview) => preview.getAttribute("data-kind"))).toEqual([
      "image",
      "video",
    ]);
    expect(previews.every((preview) => preview.getAttribute("data-variant") === "preview")).toBe(true);
    const home = getByTestId("uploader-home");
    const admin = getByTestId("uploader-admin");
    expect(home.getAttribute("data-accept")).toContain("video/quicktime");
    expect(home.getAttribute("data-browse-total")).toBe("1");
    expect(home.getAttribute("data-tags-total")).toBe("1");
    expect(home.getAttribute("data-browse-unavailable")).toBe("false");
    expect(admin.getAttribute("data-browse-total")).toBe("1");
    expect(admin.getAttribute("data-tags-total")).toBe("1");
    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "public",
      kinds: ["image", "video"],
      limit: 12,
      offset: 0,
    });
    expect(mockListPage).toHaveBeenCalledWith({
      visibility: "private",
      kinds: ["image", "video"],
      limit: 12,
      offset: 0,
    });
    expect(mockListTags).toHaveBeenCalledWith({ limit: 20, offset: 0 });
    expect(getByTestId("settings-form")).toBeInTheDocument();
    expect(getByText(/Video transcode workers \(workers\)/)).toBeInTheDocument();
    expect(getByTestId("clear-home")).toBeInTheDocument();
    expect(getByTestId("clear-admin")).toBeInTheDocument();
  });

  it("renders local unavailable picker states when browse or tag preloads fail", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockListPage.mockRejectedValue(new Error("browse down"));
    mockListTags.mockRejectedValue(new Error("tags down"));
    const { getByTestId } = render(await AdminMediaPage());
    const home = getByTestId("uploader-home");
    expect(home.getAttribute("data-browse-unavailable")).toBe("true");
    expect(home.getAttribute("data-tags-unavailable")).toBe("true");
    expect(home.getAttribute("data-browse-total")).toBe("none");
    expect(getByTestId("uploader-admin").getAttribute("data-browse-unavailable")).toBe("true");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("picker browse preload"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("picker tag preload"));
    warn.mockRestore();
  });

  it("fails closed when private media or settings are unavailable", async () => {
    mockPrivateView.mockResolvedValue(null);
    mockPublicView.mockReturnValue(null);
    mockSettings.mockRejectedValue(new Error("media down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { queryAllByTestId, getByText } = render(await AdminMediaPage());
    expect(queryAllByTestId("background-preview")).toHaveLength(0);
    expect(getByText(/Media service unavailable/)).toBeInTheDocument();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
