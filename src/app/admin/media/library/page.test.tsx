import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getSessionToken: vi.fn() }));
vi.mock("@/lib/media-library", () => ({
  listLibraryItems: vi.fn(),
  getLibraryManifests: vi.fn(),
}));
vi.mock("@/lib/private-media", () => ({
  privateLibraryAccess: vi.fn(),
}));
vi.mock("@/components/library-uploader", () => ({
  LibraryUploader: ({ maxParallel }: { maxParallel?: number }) => (
    <div data-testid="library-uploader" data-max-parallel={String(maxParallel)} />
  ),
}));
vi.mock("@/components/use-media-derivative-poll", () => ({
  useMediaDerivativePoll: vi.fn(),
}));
vi.mock("./actions", () => ({
  deleteLibraryItemAction: vi.fn(async () => ({ success: true })),
}));

import { getSessionToken } from "@/lib/auth";
import { getLibraryManifests, listLibraryItems } from "@/lib/media-library";
import type { MediaManifest } from "@/lib/media-client";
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
const mockToken = vi.mocked(getSessionToken);
const mockItems = vi.mocked(listLibraryItems);
const mockManifests = vi.mocked(getLibraryManifests);
const mockAccess = vi.mocked(privateLibraryAccess);

function item(mediaId: string, originalName: string) {
  return {
    key: `library:${mediaId}`,
    mediaId,
    originalName,
    ext: "bin",
    width: 100,
    height: 50,
    createdAt: "",
  };
}

describe("AdminMediaLibraryPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.MEDIA_UPLOAD_MAX_PARALLEL;
    mockToken.mockResolvedValue("session");
    mockAccess.mockResolvedValue({
      capability: "shared",
      fileUrl: (mediaId, file) => `/media/private/${mediaId}/${file}?cap=shared`,
    });
  });

  afterEach(() => {
    delete process.env.MEDIA_UPLOAD_MAX_PARALLEL;
  });

  it("renders manifest-driven image, video, and audio cards with one capability", async () => {
    mockItems.mockResolvedValue([
      item(TEST_ASSET_ID, "photo.png"),
      item(VIDEO, "clip.mp4"),
      item(OTHER, "track.mp3"),
    ]);
    const manifests = new Map<string, MediaManifest>([
      [TEST_ASSET_ID, testImageManifest()],
      [VIDEO, testVideoManifest({ av1: "pending", h264: "ready" })],
      [OTHER, testAudioManifest()],
    ]);
    mockManifests.mockResolvedValue(manifests);
    const { container, getByRole, getAllByRole, getByTestId } = render(
      await AdminMediaLibraryPage(),
    );

    expect(getByTestId("library-uploader").getAttribute("data-max-parallel")).toBe("3");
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
    expect(getByRole("link", { name: "track.mp3" })).toBeInTheDocument();
    expect(mockAccess).toHaveBeenCalledTimes(1);
  });

  it("shows an unavailable card when a manifest is missing", async () => {
    mockItems.mockResolvedValue([item(TEST_ASSET_ID, "photo.png")]);
    mockManifests.mockResolvedValue(new Map());
    const { getByText } = render(await AdminMediaLibraryPage());
    expect(getByText("Media unavailable")).toBeInTheDocument();
  });

  it("renders an empty library message that names audio", async () => {
    mockItems.mockResolvedValue([]);
    mockManifests.mockResolvedValue(new Map());
    const { getByText } = render(await AdminMediaLibraryPage());
    expect(getByText(/Upload an image, video, or audio file above/)).toBeInTheDocument();
  });

  it("passes the configured upload parallelism to the uploader", async () => {
    process.env.MEDIA_UPLOAD_MAX_PARALLEL = "5";
    mockItems.mockResolvedValue([]);
    mockManifests.mockResolvedValue(new Map());
    const { getByTestId } = render(await AdminMediaLibraryPage());
    expect(getByTestId("library-uploader").getAttribute("data-max-parallel")).toBe("5");
  });
});
