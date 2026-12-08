import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MediaBackground } from "./media-background";

describe("MediaBackground", () => {
  it("renders an autoplaying video with its poster", () => {
    const { container } = render(
      <MediaBackground url="/video.mp4" posterUrl="/poster.webp" kind="video" />,
    );
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("/video.mp4");
    expect(video?.getAttribute("poster")).toBe("/poster.webp");
    expect(video?.hasAttribute("autoplay")).toBe(true);
    expect(video?.hasAttribute("loop")).toBe(true);
    expect(video?.hasAttribute("playsinline")).toBe(true);
  });

  it("omits the poster attribute when no poster is available", () => {
    const { container } = render(
      <MediaBackground url="/video.mp4" posterUrl={null} kind="video" />,
    );
    expect(container.querySelector("video")?.hasAttribute("poster")).toBe(false);
  });

  it("renders images as a CSS background and never as a video", () => {
    const { container } = render(<MediaBackground url="/bg.webp" kind="image" />);
    expect(container.querySelector("video")).toBeNull();
    const root = container.firstElementChild;
    expect(root?.getAttribute("style")).toContain("/bg.webp");
  });
});
