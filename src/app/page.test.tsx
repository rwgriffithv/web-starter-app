import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/media-background", () => ({
  MediaBackground: ({
    view,
    variant,
  }: {
    view: { kind: string; sources?: Array<{ url: string }>; picture?: { img: { src: string } } };
    variant?: string;
  }) => (
    <div
      data-testid="background"
      data-kind={view.kind}
      data-variant={variant ?? "page"}
      data-src={
        view.kind === "image" ? view.picture?.img.src : view.sources?.[0]?.url ?? ""
      }
    />
  ),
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
    deleteMediaReference: vi.fn(),
    putMediaReference: vi.fn(),
    publicMediaUrl: (mediaId: string, file: string) => `/media/public/${mediaId}/${file}`,
  };
});

import { getMediaManifest, getMediaReference, type MediaManifest } from "@/lib/media-client";
import { TEST_ASSET_ID, testImageManifest, testVideoManifest } from "@/test/media-fixtures";
import HomePage from "./page";

const mockReference = vi.mocked(getMediaReference);
const mockManifest = vi.mocked(getMediaManifest);

function reference() {
  return {
    ref: {
      namespace: "web-starter-app",
      key: "home_background",
      assetId: TEST_ASSET_ID,
      payload: {},
      tags: [],
      createdAt: "",
      updatedAt: "",
    },
    asset: {
      id: TEST_ASSET_ID,
      blobId: "b".repeat(64),
      originalName: "bg.png",
      mime: "image/png",
      ext: "png",
      size: 1,
      width: 10,
      height: 10,
      kind: "image" as const,
      visibility: "public" as const,
      createdAt: "",
      referenced: true,
      referencedAt: "",
      unreferencedAt: null,
    },
  };
}

describe("HomePage background delivery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a manifest-driven image background through public URLs", async () => {
    mockReference.mockResolvedValue(reference());
    mockManifest.mockResolvedValue(testImageManifest());
    const { findByTestId } = render(await HomePage());
    const background = await findByTestId("background");
    expect(background.getAttribute("data-kind")).toBe("image");
    expect(background.getAttribute("data-src")).toBe(
      `/media/public/${TEST_ASSET_ID}/lg.jpg`,
    );
  });

  it("renders a video background from its manifest", async () => {
    mockReference.mockResolvedValue(reference());
    mockManifest.mockResolvedValue(testVideoManifest());
    const { findByTestId } = render(await HomePage());
    const background = await findByTestId("background");
    expect(background.getAttribute("data-kind")).toBe("video");
    expect(background.getAttribute("data-src")).toContain(
      `/media/public/${TEST_ASSET_ID}/av1.webm`,
    );
  });

  it("omits the background when the reference or manifest is unavailable", async () => {
    mockReference.mockRejectedValue(new Error("media down"));
    const first = render(await HomePage());
    expect(first.queryByTestId("background")).toBeNull();

    mockReference.mockResolvedValue(reference());
    mockManifest.mockRejectedValue(new Error("manifest down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const second = render(await HomePage());
    expect(second.queryByTestId("background")).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does not render non-image/video manifests as backgrounds", async () => {
    mockReference.mockResolvedValue(reference());
    mockManifest.mockResolvedValue({
      ...testImageManifest(),
      kind: "audio",
      image: undefined,
    } as unknown as MediaManifest);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { queryByTestId } = render(await HomePage());
    expect(queryByTestId("background")).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
