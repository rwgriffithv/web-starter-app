import { fireEvent, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildMediaDelivery, type VideoDeliveryView } from "@/lib/media-delivery";
import { TEST_ASSET_ID, testVideoManifest } from "@/test/media-fixtures";
import { MediaVideo } from "./media-video";

function viewFor(
  statuses: Parameters<typeof testVideoManifest>[0] = {},
  urlPrefix = "cap-old",
): VideoDeliveryView {
  return buildMediaDelivery(testVideoManifest(statuses), {
    fileUrl: (file) => `/media/private/${TEST_ASSET_ID}/${file}?cap=${urlPrefix}`,
  }) as VideoDeliveryView;
}

describe("MediaVideo", () => {
  it("renders modern-first container-MIME sources and the native JPEG poster baseline", () => {
    const { container } = render(
      <MediaVideo view={viewFor()} variant="player" label="Clip" />,
    );
    const root = container.querySelector(".media-video");
    expect(root?.classList.contains("media-video-player")).toBe(true);
    expect(root?.classList.contains("media-video-background")).toBe(false);
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(video?.getAttribute("poster")).toBe(
      `/media/private/${TEST_ASSET_ID}/poster.jpg?cap=cap-old`,
    );
    expect(video?.getAttribute("aria-label")).toBe("Clip");
    const sources = Array.from(video?.querySelectorAll("source") ?? []);
    expect(sources.map((source) => source.getAttribute("type"))).toEqual([
      "video/webm",
      "video/mp4",
    ]);
    expect(sources.map((source) => source.getAttribute("src"))).toEqual([
      `/media/private/${TEST_ASSET_ID}/av1.webm?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/h264.mp4?cap=cap-old`,
    ]);
    expect(sources.every((source) => !(source.getAttribute("type") ?? "").includes("codecs"))).toBe(true);
    const overlay = container.querySelector(".media-video-poster");
    expect(overlay?.getAttribute("data-hydrated")).toBe("true");
    expect(overlay?.getAttribute("data-visible")).toBe("true");
    const posterSources = Array.from(overlay?.querySelectorAll("source") ?? []);
    expect(posterSources.map((source) => source.getAttribute("type"))).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(overlay?.querySelector("img")?.getAttribute("src")).toContain(`/poster.jpg?cap=cap-old`);
  });

  it("renders background playback attributes", () => {
    const { container } = render(<MediaVideo view={viewFor()} variant="background" />);
    const root = container.querySelector(".media-video");
    expect(root?.classList.contains("media-video-background")).toBe(true);
    expect(root?.classList.contains("media-video-player")).toBe(false);
    const video = container.querySelector("video");
    expect(video?.hasAttribute("autoplay")).toBe(true);
    expect((video as HTMLVideoElement).muted).toBe(true);
    expect(video?.hasAttribute("loop")).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
    expect(video?.hasAttribute("controls")).toBe(false);
    expect(video?.getAttribute("preload")).toBe("auto");
    expect(video?.getAttribute("aria-hidden")).toBe("true");
  });

  it("starts with the overlay disabled before hydration while the native poster remains", () => {
    const html = renderToString(<MediaVideo view={viewFor()} variant="player" />);
    expect(html).toContain(`poster="/media/private/${TEST_ASSET_ID}/poster.jpg?cap=cap-old"`);
    expect(html).toContain('data-hydrated="false"');
    expect(html).toContain('data-visible="false"');
    expect(html).toContain('type="video/webm"');
    expect(html).toContain('type="video/mp4"');
  });

  it("hides the poster overlay on play, focus, and pointerdown, and restores it on error", () => {
    const { container } = render(<MediaVideo view={viewFor()} variant="player" />);
    const overlay = () => container.querySelector(".media-video-poster");
    const video = container.querySelector("video")!;
    expect(overlay()?.getAttribute("data-visible")).toBe("true");

    fireEvent.play(video);
    expect(overlay()?.getAttribute("data-visible")).toBe("false");

    // Re-render with the same ready source set to restore visible overlay input.
    const { container: secondContainer } = render(
      <MediaVideo view={viewFor()} variant="player" />,
    );
    const secondVideo = secondContainer.querySelector("video")!;
    const secondOverlay = () => secondContainer.querySelector(".media-video-poster");
    fireEvent.focus(secondVideo);
    expect(secondOverlay()?.getAttribute("data-visible")).toBe("false");
    fireEvent.error(secondVideo);
    expect(secondOverlay()?.getAttribute("data-visible")).toBe("true");
    expect(secondContainer.querySelector(".media-status")?.textContent).toBe(
      "Video playback failed.",
    );

    const { container: thirdContainer } = render(
      <MediaVideo view={viewFor()} variant="player" />,
    );
    const thirdVideo = thirdContainer.querySelector("video")!;
    fireEvent.pointerDown(thirdVideo);
    expect(thirdContainer.querySelector(".media-video-poster")?.getAttribute("data-visible")).toBe(
      "false",
    );
  });

  it("shows only a static poster and status when no derivative is ready", () => {
    const processing = render(
      <MediaVideo view={viewFor({ av1: "running", h264: "pending" })} variant="player" />,
    );
    expect(processing.container.querySelector("video")).toBeNull();
    expect(processing.container.querySelector(".media-video-poster-static img")?.getAttribute("src")).toContain(
      "poster.jpg",
    );
    expect(processing.container.querySelector(".media-status")?.textContent).toBe(
      "Processing video…",
    );

    const failed = render(
      <MediaVideo view={viewFor({ av1: "failed", h264: "failed" })} variant="player" />,
    );
    expect(failed.container.querySelector("video")).toBeNull();
    expect(failed.container.querySelector(".media-video-poster-static")).not.toBeNull();
    expect(failed.container.querySelector(".media-status")?.textContent).toBe(
      "Video processing failed.",
    );
  });

  it("does not show the video element as the status container", () => {
    const { container } = render(
      <MediaVideo view={viewFor({ av1: "ready", h264: "pending" })} variant="player" />,
    );
    const status = container.querySelector(".media-status");
    expect(status?.textContent).toBe("Optimizing additional video formats…");
    expect(status?.closest("video")).toBeNull();
    expect(container.querySelector("video")?.textContent).toBe("");
  });

  it("can suppress derivative status text while retaining playback errors", () => {
    const pending = render(
      <MediaVideo
        view={viewFor({ av1: "running", h264: "pending" })}
        variant="player"
        showStatus={false}
      />,
    );
    expect(pending.container.querySelector(".media-video-poster-static")).not.toBeNull();
    expect(pending.container.querySelector(".media-status")).toBeNull();

    const ready = render(
      <MediaVideo view={viewFor()} variant="player" showStatus={false} />,
    );
    fireEvent.error(ready.container.querySelector("video")!);
    expect(ready.container.querySelector(".media-status")?.textContent).toBe(
      "Video playback failed.",
    );
  });

  it("suppresses all background status when hidden and uses the status slot when shown", () => {
    const page = render(
      <MediaVideo view={viewFor()} variant="background" showStatus={false} />,
    );
    fireEvent.error(page.container.querySelector("video")!);
    expect(page.container.querySelector(".media-status")).toBeNull();

    const preview = render(
      <MediaVideo
        view={viewFor({ av1: "running", h264: "pending" })}
        variant="background"
        statusClassName="preview-status-slot"
      />,
    );
    const status = preview.container.querySelector(".media-status.preview-status-slot");
    expect(status?.textContent).toBe("Processing video…");
  });

  it("keeps the video element and unchanged source URLs stable across status-only updates", () => {
    const { container, rerender } = render(
      <MediaVideo
        view={viewFor({ av1: "pending", h264: "ready" })}
        variant="player"
      />,
    );
    const firstVideo = container.querySelector("video");
    rerender(
      <MediaVideo
        view={viewFor({ av1: "running", h264: "ready" })}
        variant="player"
      />,
    );
    const secondVideo = container.querySelector("video");
    expect(secondVideo).toBe(firstVideo);
    const sources = Array.from(container.querySelectorAll("video source"));
    expect(sources.map((source) => source.getAttribute("src"))).toEqual([
      `/media/private/${TEST_ASSET_ID}/h264.mp4?cap=cap-old`,
    ]);
  });

  it("remounts the video and reloads sources only when the ready-source set changes", () => {
    const { container, rerender } = render(
      <MediaVideo view={viewFor({ av1: "pending", h264: "ready" })} variant="player" />,
    );
    const firstVideo = container.querySelector("video");
    expect(container.querySelectorAll("video source")).toHaveLength(1);
    rerender(<MediaVideo view={viewFor({ av1: "ready", h264: "ready" })} variant="player" />);
    const secondVideo = container.querySelector("video");
    expect(secondVideo).not.toBe(firstVideo);
    expect(
      Array.from(container.querySelectorAll("video source")).map((source) =>
        source.getAttribute("src"),
      ),
    ).toEqual([
      `/media/private/${TEST_ASSET_ID}/av1.webm?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/h264.mp4?cap=cap-old`,
    ]);
  });
});
