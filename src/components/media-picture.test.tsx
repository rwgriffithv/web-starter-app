import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buildMediaDelivery, type ImageDeliveryView, type PictureImageView } from "@/lib/media-delivery";
import { TEST_ASSET_ID, testImageManifest } from "@/test/media-fixtures";
import { MediaPicture } from "./media-picture";

function pictureFixture(): PictureImageView {
  const view = buildMediaDelivery(testImageManifest(), {
    fileUrl: (file) => `/media/public/${TEST_ASSET_ID}/${file}`,
    sizes: "(max-width: 640px) 100vw, 50vw",
  }) as ImageDeliveryView;
  if (!view.picture) throw new Error("expected picture");
  return view.picture;
}

describe("MediaPicture", () => {
  it("renders ordered sources and the JPEG fallback img with sizing and alt text", () => {
    const { container } = render(
      <MediaPicture picture={pictureFixture()} alt="A photo" loading="eager" decoding="sync" />,
    );
    const picture = container.querySelector("picture");
    expect(picture).not.toBeNull();
    const sources = Array.from(container.querySelectorAll("source"));
    expect(sources.map((source) => source.getAttribute("type"))).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(sources[0]?.getAttribute("srcset")).toBe(
      `/media/public/${TEST_ASSET_ID}/sm.avif 640w, ` +
        `/media/public/${TEST_ASSET_ID}/lg.avif 1280w`,
    );
    expect(sources.every((source) => source.getAttribute("sizes") === "(max-width: 640px) 100vw, 50vw")).toBe(true);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(`/media/public/${TEST_ASSET_ID}/lg.jpg`);
    expect(img?.getAttribute("srcset")).toBe(
      `/media/public/${TEST_ASSET_ID}/sm.jpg 640w, ` +
        `/media/public/${TEST_ASSET_ID}/lg.jpg 1280w`,
    );
    expect(img?.getAttribute("sizes")).toBe("(max-width: 640px) 100vw, 50vw");
    expect(img?.getAttribute("width")).toBe("1280");
    expect(img?.getAttribute("height")).toBe("720");
    expect(img?.getAttribute("loading")).toBe("eager");
    expect(img?.getAttribute("decoding")).toBe("sync");
    expect(img?.getAttribute("alt")).toBe("A photo");
    expect(container.innerHTML).not.toContain("original.");
  });
});
