import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/lib/auth", () => ({ getSessionToken: vi.fn() }));
vi.mock("@/lib/media-library", () => ({
  libraryReferenceKey: (assetId: string) => `library:${assetId}`,
}));
vi.mock("@/lib/private-media", () => ({
  privateAssetAccess: vi.fn(),
}));
vi.mock("@/components/use-media-derivative-poll", () => ({
  useMediaDerivativePoll: vi.fn(),
}));
vi.mock("@/lib/media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  }
  return {
    MEDIA_READ_TIMEOUT_MS: 3000,
    MediaServiceError,
    mediaReferenceNamespace: () => "web-starter-app",
    getMediaReference: vi.fn(),
    getMediaManifest: vi.fn(),
  };
});

import { notFound } from "next/navigation";
import { getSessionToken } from "@/lib/auth";
import {
  getMediaManifest,
  getMediaReference,
  MediaServiceError,
} from "@/lib/media-client";
import { privateAssetAccess } from "@/lib/private-media";
import { useMediaDerivativePoll } from "@/components/use-media-derivative-poll";
import {
  TEST_ASSET_ID,
  testAudioManifest,
  testDocumentManifest,
  testImageManifest,
  testVideoManifest,
} from "@/test/media-fixtures";
import AdminMediaAssetPage from "./page";

const mockToken = vi.mocked(getSessionToken);
const mockReference = vi.mocked(getMediaReference);
const mockManifest = vi.mocked(getMediaManifest);
const mockAccess = vi.mocked(privateAssetAccess);
const mockPoll = vi.mocked(useMediaDerivativePoll);

interface ReferenceOptions {
  visibility?: "public" | "private";
  tags?: Array<{ id: string; name: string }>;
}

function reference(assetId = TEST_ASSET_ID, options: ReferenceOptions = {}) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: `library:${assetId}`,
      assetId,
      payload: {},
      tags: options.tags ?? [],
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: assetId,
      blobId: "b".repeat(64),
      originalName: "asset",
      mime: "image/png",
      ext: "png",
      size: 1,
      width: 10,
      height: 10,
      kind: "image" as const,
      visibility: options.visibility ?? ("private" as const),
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

function params(id = TEST_ASSET_ID) {
  return Promise.resolve({ id });
}

describe("AdminMediaAssetPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockToken.mockResolvedValue("session");
    mockReference.mockResolvedValue(reference());
    mockAccess.mockResolvedValue({
      capability: "asset-cap",
      fileUrl: (mediaId, file) => `/media/private/${mediaId}/${file}?cap=asset-cap`,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders a pending video asset with ordered sources, poster, derivative statuses, and status polling", async () => {
    mockManifest.mockResolvedValue(testVideoManifest({ av1: "pending", h264: "ready" }));
    const { container } = render(
      await AdminMediaAssetPage({ params: params() }),
    );
    const video = container.querySelector("video");
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.getAttribute("poster")).toContain("poster.jpg?cap=asset-cap");
    expect(
      Array.from(container.querySelectorAll("video source")).map((source) =>
        source.getAttribute("type"),
      ),
    ).toEqual(["video/mp4"]);
    expect(container.innerHTML).toContain("Video derivatives");
    expect(container.innerHTML).toContain("pending");
    expect(container.innerHTML).toContain("ready");
    expect(container.querySelector("img[alt]")).not.toBeNull();
    expect(mockPoll).toHaveBeenCalledWith(
      expect.objectContaining({
        pending: true,
        assetIds: [TEST_ASSET_ID],
        source: "admin",
      }),
    );
  });

  it("renders image and audio assets with manifest-driven players", async () => {
    mockManifest.mockResolvedValue(testImageManifest());
    const image = render(await AdminMediaAssetPage({ params: params() }));
    expect(image.container.querySelectorAll("picture source")).toHaveLength(2);
    expect(image.container.querySelector("picture img")?.getAttribute("src")).toContain(
      "lg.jpg?cap=asset-cap",
    );
    cleanup();

    const audioId = "d".repeat(64);
    mockReference.mockResolvedValue(reference(audioId));
    mockManifest.mockResolvedValue(testAudioManifest());
    const audio = render(await AdminMediaAssetPage({ params: params(audioId) }));
    expect(
      Array.from(audio.container.querySelectorAll("audio source")).map((source) =>
        source.getAttribute("type"),
      ),
    ).toEqual(["audio/ogg", "audio/mp4"]);
    expect(audio.container.innerHTML).toContain("Audio derivatives");
    expect(mockPoll).not.toHaveBeenCalled();
  });

  it("renders documents as original download links", async () => {
    mockManifest.mockResolvedValue(testDocumentManifest());
    mockReference.mockResolvedValue({
      ...reference(),
      asset: { ...reference().asset, kind: "document", mime: "application/pdf", ext: "pdf" },
    });
    const { getByRole } = render(await AdminMediaAssetPage({ params: params() }));
    const link = getByRole("link", { name: "Download report.pdf" });
    expect(link.getAttribute("href")).toBe(
      `/media/private/${TEST_ASSET_ID}/original.pdf?cap=asset-cap`,
    );
  });

  it("renders public library assets with public URLs, tags, and no private capability", async () => {
    const tagId = "e".repeat(64);
    mockReference.mockResolvedValue(
      reference(TEST_ASSET_ID, {
        visibility: "public",
        tags: [{ id: tagId, name: "Hero" }],
      }),
    );
    mockManifest.mockResolvedValue(testImageManifest());
    const { container, getByText } = render(
      await AdminMediaAssetPage({ params: params() }),
    );
    expect(container.querySelector("picture img")?.getAttribute("src")).toBe(
      `/media/public/${TEST_ASSET_ID}/lg.jpg`,
    );
    expect(container.innerHTML).not.toContain("cap=");
    expect(mockAccess).not.toHaveBeenCalled();
    expect(getByText("Public")).toBeInTheDocument();
    expect(getByText("Hero")).toBeInTheDocument();
  });

  it("fails closed when the capability mint is unavailable", async () => {
    mockManifest.mockResolvedValue(testImageManifest());
    mockAccess.mockResolvedValue(null);
    const { getByText } = render(await AdminMediaAssetPage({ params: params() }));
    expect(getByText(/Private media is unavailable/)).toBeInTheDocument();
  });

  it("returns notFound for invalid ids, missing references, or missing manifests", async () => {
    await expect(AdminMediaAssetPage({ params: params("bad") })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    mockReference.mockRejectedValueOnce(new MediaServiceError(404, "not_found"));
    await expect(AdminMediaAssetPage({ params: params() })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    mockManifest.mockRejectedValueOnce(new MediaServiceError(404, "not_found"));
    await expect(AdminMediaAssetPage({ params: params() })).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(notFound).toHaveBeenCalled();
  });
});
