import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { BackgroundDeliveryView } from "@/lib/media-delivery";
import MediaBackground from "./MediaBackground.vue";

const picture = {
  sources: [
    {
      type: "image/avif",
      srcSet: "/media/public/background/sm.avif 640w, /media/public/background/lg.avif 1920w",
      sizes: "100vw",
    },
  ],
  img: {
    src: "/media/public/background/lg.jpg",
    srcSet: "/media/public/background/sm.jpg 640w, /media/public/background/lg.jpg 1920w",
    sizes: "100vw",
    width: 1920,
    height: 1080,
  },
};

function imageView(): BackgroundDeliveryView {
  return {
    kind: "image",
    picture,
    alt: "",
    loading: "eager",
    decoding: "async",
    width: 1920,
    height: 1080,
  };
}

function videoView(): BackgroundDeliveryView {
  return {
    kind: "video",
    status: "ready",
    sources: [],
    poster: picture,
    posterJpegUrl: picture.img.src,
    entries: [],
    width: 1920,
    height: 1080,
    durationMs: 10_000,
    size: 1000,
    hasPending: false,
  };
}

describe("MediaBackground", () => {
  it("prioritizes the page background image", () => {
    const wrapper = mount(MediaBackground, {
      props: { view: imageView(), variant: "page" },
    });

    expect(wrapper.get("img").attributes("fetchpriority")).toBe("high");
  });

  it("does not prioritize preview background images", () => {
    const wrapper = mount(MediaBackground, {
      props: { view: imageView(), variant: "preview" },
    });

    expect(wrapper.get("img").attributes("fetchpriority")).toBeUndefined();
  });

  it("prioritizes page background video posters", () => {
    const wrapper = mount(MediaBackground, {
      props: { view: videoView(), variant: "page" },
    });

    expect(wrapper.get("img").attributes("fetchpriority")).toBe("high");
  });

  it("does not prioritize preview background video posters", () => {
    const wrapper = mount(MediaBackground, {
      props: { view: videoView(), variant: "preview" },
    });

    expect(wrapper.get("img").attributes("fetchpriority")).toBeUndefined();
  });
});
