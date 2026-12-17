import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMediaDelivery, type VideoDeliveryView } from "@/lib/media-delivery";
import {
  TEST_ASSET_ID,
  testImageManifest,
  testVideoManifest,
} from "@/test/media-fixtures";
import { MediaBackground } from "./media-background";
import { DERIVATIVE_POLL_INTERVAL_MS } from "./use-media-derivative-poll";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function pollTick(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DERIVATIVE_POLL_INTERVAL_MS);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

const fetchMock = vi.fn();

describe("MediaBackground", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders an image via a responsive picture, not a CSS background image", () => {
    const view = buildMediaDelivery(testImageManifest(), {
      fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
      sizes: "100vw",
      alt: "",
      loading: "eager",
    });
    if (view.kind !== "image") throw new Error("expected image");
    const { container } = render(<MediaBackground view={view} />);
    const root = container.firstElementChild;
    expect(root?.classList.contains("media-background")).toBe(true);
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(root?.getAttribute("style")).toBeNull();
    expect(root?.querySelector("video")).toBeNull();
    expect(root?.querySelectorAll("picture source")).toHaveLength(2);
    expect(root?.querySelector("picture")?.classList.contains("media-background-picture")).toBe(true);
    expect(root?.querySelector("picture img")?.getAttribute("alt")).toBe("");
    expect(root?.querySelector("picture img")?.getAttribute("src")).toContain("/lg.jpg");
    expect(root?.querySelector(".media-background-overlay")).not.toBeNull();
  });

  it("renders a video with background controls and a poster chain", () => {
    const view = buildMediaDelivery(testVideoManifest(), {
      fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
      sizes: "100vw",
      alt: "",
      loading: "eager",
    }) as VideoDeliveryView;
    const { container } = render(<MediaBackground view={view} variant="preview" />);
    const root = container.firstElementChild;
    expect(root?.classList.contains("media-background-preview")).toBe(true);
    const videoRoot = root?.querySelector(".media-video");
    expect(videoRoot?.classList.contains("media-background-video")).toBe(true);
    expect(videoRoot?.classList.contains("media-video-background")).toBe(true);
    const video = root?.querySelector("video");
    expect(video?.hasAttribute("autoplay")).toBe(true);
    expect((video as HTMLVideoElement).muted).toBe(true);
    expect(video?.hasAttribute("loop")).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.getAttribute("poster")).toContain("/poster.jpg");
    expect(root?.querySelector(".media-video-poster picture source")?.getAttribute("type")).toBe(
      "image/avif",
    );
  });

  it("keeps status in previews through the status slot and suppresses it on page backgrounds", () => {
    const pending = buildMediaDelivery(
      testVideoManifest({ av1: "running", h264: "pending" }),
      {
        fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
        sizes: "100vw",
        alt: "",
        loading: "eager",
      },
    ) as VideoDeliveryView;

    const page = render(<MediaBackground view={pending} />);
    expect(page.container.querySelector(".media-status")).toBeNull();
    page.unmount();

    const preview = render(<MediaBackground view={pending} variant="preview" />);
    const status = preview.container.querySelector(".media-background-preview-status");
    expect(status?.classList.contains("media-status")).toBe(true);
    expect(status?.textContent).toBe("Processing video…");
    preview.unmount();

    const ready = buildMediaDelivery(testVideoManifest(), {
      fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
      sizes: "100vw",
      alt: "",
      loading: "eager",
    }) as VideoDeliveryView;
    const pageError = render(<MediaBackground view={ready} />);
    fireEvent.error(pageError.container.querySelector("video")!);
    expect(pageError.container.querySelector(".media-status")).toBeNull();
    pageError.unmount();

    const previewError = render(<MediaBackground view={ready} variant="preview" />);
    fireEvent.error(previewError.container.querySelector("video")!);
    expect(
      previewError.container.querySelector(".media-background-preview-status")?.textContent,
    ).toBe("Video playback failed.");
  });

  it("polls a pending private background video without replacing its capability scope", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const pending = buildMediaDelivery(
      testVideoManifest({ av1: "pending", h264: "pending" }),
      {
        fileUrl: (file) => `/media/private/${TEST_ASSET_ID}/${file}?cap=cap-old`,
        sizes: "100vw",
        alt: "",
        loading: "eager",
      },
    ) as VideoDeliveryView;
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        items: [testVideoManifest({ av1: "ready", h264: "ready" })],
      }),
    );
    const { container } = render(
      <MediaBackground
        view={pending}
        variant="preview"
        poll={{
          mediaId: TEST_ASSET_ID,
          urlScope: { visibility: "private", capability: "cap-old" },
        }}
      />,
    );
    expect(container.querySelector(".media-video-poster-static")).not.toBeNull();
    expect(container.querySelector("video")).toBeNull();
    expect(
      container.querySelector(".media-background-preview-status")?.textContent,
    ).toBe("Processing video…");

    await pollTick();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/media/derivative-status",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ assetIds: [TEST_ASSET_ID] }),
      }),
    );
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(
      Array.from(video?.querySelectorAll("source") ?? []).map((source) =>
        source.getAttribute("src"),
      ),
    ).toEqual([
      `/media/private/${TEST_ASSET_ID}/av1.webm?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/h264.mp4?cap=cap-old`,
    ]);
    expect(video?.getAttribute("poster")).toBe(
      `/media/private/${TEST_ASSET_ID}/poster.jpg?cap=cap-old`,
    );
    expect(container.querySelector(".media-status")).toBeNull();
  });

  it("polls a pending public home background through the public status route", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const pending = buildMediaDelivery(
      testVideoManifest({ av1: "pending", h264: "ready" }),
      {
        fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
        sizes: "100vw",
        alt: "",
        loading: "eager",
      },
    ) as VideoDeliveryView;
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        items: [testVideoManifest({ av1: "ready", h264: "ready" })],
      }),
    );
    const { container } = render(
      <MediaBackground
        view={pending}
        poll={{
          mediaId: TEST_ASSET_ID,
          urlScope: { visibility: "public" },
        }}
      />,
    );
    expect(container.querySelector(".media-status")).toBeNull();

    await pollTick();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/media/background-status?assetId=${TEST_ASSET_ID}`,
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
    expect(container.querySelectorAll("video source")).toHaveLength(2);
    expect(
      Array.from(container.querySelectorAll("video source")).every((source) =>
        (source.getAttribute("src") ?? "").startsWith(`/media/public/${TEST_ASSET_ID}/`),
      ),
    ).toBe(true);
  });
});
