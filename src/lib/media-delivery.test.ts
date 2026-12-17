import { describe, expect, it, vi } from "vitest";
import {
  buildMediaDelivery,
  buildPictureView,
  mediaDerivativeBadge,
  mediaFileUrl,
  mediaFileUrlBuilder,
  type AudioDeliveryView,
  type DocumentDeliveryView,
  type ImageDeliveryView,
  type VideoDeliveryView,
} from "./media-delivery";
import {
  TEST_ASSET_ID,
  testAudioManifest,
  testDocumentManifest,
  testImageManifest,
  testImageSet,
  testPosterSet,
  testVideoManifest,
} from "@/test/media-fixtures";

function fileUrl(file: string): string {
  return `/media/public/${TEST_ASSET_ID}/${file}`;
}

describe("image delivery mapping", () => {
  it("emits AVIF/WebP sources and a JPEG fallback with width descriptors and sizes", () => {
    const view = buildMediaDelivery(testImageManifest(), {
      fileUrl,
      sizes: "(max-width: 640px) 100vw, 50vw",
      alt: "A photo",
    }) as ImageDeliveryView;
    expect(view.kind).toBe("image");
    expect(view.alt).toBe("A photo");
    expect(view.loading).toBe("lazy");
    expect(view.decoding).toBe("async");
    expect(view.picture?.sources.map((source) => source.type)).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(view.picture?.sources[0]).toEqual({
      type: "image/avif",
      srcSet:
        `/media/public/${TEST_ASSET_ID}/sm.avif 640w, ` +
        `/media/public/${TEST_ASSET_ID}/lg.avif 1280w`,
      sizes: "(max-width: 640px) 100vw, 50vw",
    });
    expect(view.picture?.sources[1]?.srcSet).toContain("lg.webp 1280w");
    expect(view.picture?.img).toEqual({
      src: `/media/public/${TEST_ASSET_ID}/lg.jpg`,
      srcSet:
        `/media/public/${TEST_ASSET_ID}/sm.jpg 640w, ` +
        `/media/public/${TEST_ASSET_ID}/lg.jpg 1280w`,
      sizes: "(max-width: 640px) 100vw, 50vw",
      width: 1280,
      height: 720,
    });
    expect(JSON.stringify(view)).not.toContain("original.");
  });

  it("keeps lazy variants with null materialized sizes and honors options", () => {
    const view = buildMediaDelivery(testImageManifest(), {
      fileUrl,
      alt: "Hero",
      loading: "eager",
      decoding: "sync",
    }) as ImageDeliveryView;
    expect(view.loading).toBe("eager");
    expect(view.decoding).toBe("sync");
    expect(view.picture?.img.src).toContain("lg.jpg");
    expect(view.picture?.sources[0]?.sizes).toBe("100vw");
  });

  it("supports single-width plans", () => {
    const view = buildMediaDelivery(
      testImageManifest({
        image: testImageSet([{ name: "thumb", width: 100, height: 50 }]),
      }),
      { fileUrl },
    ) as ImageDeliveryView;
    expect(view.picture?.img.width).toBe(100);
    expect(view.picture?.img.src).toBe(`/media/public/${TEST_ASSET_ID}/thumb.jpg`);
  });
});

describe("video delivery mapping", () => {
  it("lists ready sources modern-first with container MIME only and a poster chain", () => {
    const view = buildMediaDelivery(testVideoManifest(), {
      fileUrl,
      sizes: "100vw",
    }) as VideoDeliveryView;
    expect(view.kind).toBe("video");
    expect(view.status).toBe("ready");
    expect(view.hasPending).toBe(false);
    expect(view.sources).toEqual([
      {
        variant: "av1",
        file: "av1.webm",
        url: `/media/public/${TEST_ASSET_ID}/av1.webm`,
        type: "video/webm",
      },
      {
        variant: "h264",
        file: "h264.mp4",
        url: `/media/public/${TEST_ASSET_ID}/h264.mp4`,
        type: "video/mp4",
      },
    ]);
    for (const source of view.sources) {
      expect(source.type).not.toContain("codecs");
      expect(source.type.includes(";")).toBe(false);
      expect(source.url).not.toContain("original.");
    }
    expect(view.poster?.sources.map((source) => source.type)).toEqual([
      "image/avif",
      "image/webp",
    ]);
    expect(view.poster?.img.src).toBe(`/media/public/${TEST_ASSET_ID}/poster.jpg`);
    expect(view.posterJpegUrl).toBe(`/media/public/${TEST_ASSET_ID}/poster.jpg`);
    expect(view.width).toBe(1280);
    expect(view.height).toBe(720);
    expect(view.durationMs).toBe(5000);
    expect(view.size).toBe(1234);
  });

  it("serves available fallback sources while the modern source is still processing", () => {
    const view = buildMediaDelivery(testVideoManifest({ av1: "pending", h264: "ready" }), {
      fileUrl,
    }) as VideoDeliveryView;
    expect(view.status).toBe("ready");
    expect(view.hasPending).toBe(true);
    expect(view.sources.map((source) => source.variant)).toEqual(["h264"]);
  });

  it("reports processing without ready sources and failed when all entries are failed", () => {
    const processing = buildMediaDelivery(
      testVideoManifest({ av1: "running", h264: "pending" }),
      { fileUrl },
    ) as VideoDeliveryView;
    expect(processing.status).toBe("processing");
    expect(processing.hasPending).toBe(true);
    expect(processing.sources).toEqual([]);
    expect(processing.size).toBeNull();
    expect(processing.width).toBe(1920);
    expect(processing.poster).not.toBeNull();

    const failed = buildMediaDelivery(
      testVideoManifest({ av1: "failed", h264: "failed" }),
      { fileUrl },
    ) as VideoDeliveryView;
    expect(failed.status).toBe("failed");
    expect(failed.hasPending).toBe(false);
    expect(failed.sources).toEqual([]);
    expect(failed.poster).not.toBeNull();
  });

  it("drops unready poster files so pending posters do not become source URLs", () => {
    const view = buildMediaDelivery(
      testVideoManifest({ av1: "pending", h264: "pending" }, { poster: testPosterSet(null) }),
      { fileUrl },
    ) as VideoDeliveryView;
    expect(view.poster).toBeNull();
    expect(view.posterJpegUrl).toBeNull();
  });

  it("omits audio codec metadata when the source video has no audio", () => {
    const manifest = testVideoManifest();
    manifest.video = manifest.video!.map((entry) => ({ ...entry, audioCodec: null }));
    const view = buildMediaDelivery(manifest, { fileUrl }) as VideoDeliveryView;
    expect(view.entries.every((entry) => entry.audioCodec === null)).toBe(true);
    expect(view.sources.map((source) => source.type)).toEqual(["video/webm", "video/mp4"]);
  });
});

describe("audio delivery mapping", () => {
  it("lists ready Opus then AAC sources with container MIME only", () => {
    const view = buildMediaDelivery(testAudioManifest(), { fileUrl }) as AudioDeliveryView;
    expect(view.kind).toBe("audio");
    expect(view.status).toBe("ready");
    expect(view.hasPending).toBe(false);
    expect(view.sources).toEqual([
      {
        variant: "opus",
        file: "opus.opus",
        url: `/media/public/${TEST_ASSET_ID}/opus.opus`,
        type: "audio/ogg",
      },
      {
        variant: "aac",
        file: "aac.m4a",
        url: `/media/public/${TEST_ASSET_ID}/aac.m4a`,
        type: "audio/mp4",
      },
    ]);
    expect(view.sources.every((source) => !source.type.includes("codecs"))).toBe(true);
    expect(view.durationMs).toBe(12000);
    expect(view.size).toBe(900);
  });

  it("keeps ready sources while the other entry is pending and reports terminal failure", () => {
    const partial = buildMediaDelivery(testAudioManifest({ opus: "ready", aac: "running" }), {
      fileUrl,
    }) as AudioDeliveryView;
    expect(partial.status).toBe("ready");
    expect(partial.hasPending).toBe(true);
    expect(partial.sources.map((source) => source.variant)).toEqual(["opus"]);

    const failed = buildMediaDelivery(testAudioManifest({ opus: "failed", aac: "failed" }), {
      fileUrl,
    }) as AudioDeliveryView;
    expect(failed.status).toBe("failed");
    expect(failed.sources).toEqual([]);
    expect(failed.hasPending).toBe(false);
    expect(failed.size).toBeNull();

    const processing = buildMediaDelivery(testAudioManifest({ opus: "pending", aac: "running" }), {
      fileUrl,
    }) as AudioDeliveryView;
    expect(processing.status).toBe("processing");
    expect(processing.hasPending).toBe(true);
  });
});

describe("document delivery mapping", () => {
  it("maps the original download name and metadata", () => {
    const builder = vi.fn((file: string) => `/files/${file}`);
    const view = buildMediaDelivery(testDocumentManifest(), { fileUrl: builder }) as DocumentDeliveryView;
    expect(view).toEqual({
      kind: "document",
      file: "original.pdf",
      url: "/files/original.pdf",
      mime: "application/pdf",
      size: 42,
      originalName: "report.pdf",
    });
    expect(builder).toHaveBeenCalledWith("original.pdf");
  });
});

describe("media URL scopes and derivative badges", () => {
  it("builds public and private URLs from an existing capability scope", () => {
    expect(mediaFileUrl({ visibility: "public" }, TEST_ASSET_ID, "lg.jpg")).toBe(
      `/media/public/${TEST_ASSET_ID}/lg.jpg`,
    );
    expect(
      mediaFileUrl(
        { visibility: "private", capability: "a+b/c" },
        TEST_ASSET_ID,
        "av1.webm",
      ),
    ).toBe(`/media/private/${TEST_ASSET_ID}/av1.webm?cap=a%2Bb%2Fc`);
    const builder = mediaFileUrlBuilder(
      { visibility: "private", capability: "cap-old" },
      TEST_ASSET_ID,
    );
    expect(builder("lg.jpg")).toBe(`/media/private/${TEST_ASSET_ID}/lg.jpg?cap=cap-old`);
    expect(builder("poster.jpg")).toBe(
      `/media/private/${TEST_ASSET_ID}/poster.jpg?cap=cap-old`,
    );
  });

  it("derives title-row badges from derivative state", () => {
    const badgeFor = (manifest: ReturnType<typeof testVideoManifest>) =>
      mediaDerivativeBadge(buildMediaDelivery(manifest, { fileUrl }));
    expect(badgeFor(testVideoManifest({ av1: "running", h264: "pending" }))).toBe(
      "Processing",
    );
    expect(badgeFor(testVideoManifest({ av1: "pending", h264: "ready" }))).toBe(
      "Optimizing",
    );
    expect(badgeFor(testVideoManifest({ av1: "failed", h264: "failed" }))).toBe(
      "Failed",
    );
    expect(badgeFor(testVideoManifest())).toBeNull();
    expect(
      mediaDerivativeBadge(buildMediaDelivery(testImageManifest(), { fileUrl })),
    ).toBeNull();
    expect(mediaDerivativeBadge(null)).toBeNull();
  });
});

describe("buildPictureView", () => {
  it("filters formats with no files and returns null when nothing is usable", () => {
    const empty = { formats: testImageSet([]).formats };
    expect(buildPictureView(empty, { fileUrl, sizes: "100vw" })).toBeNull();
  });

  it("uses materialized poster files only", () => {
    const poster = testPosterSet();
    poster.formats[0]!.files[0]!.size = null;
    poster.formats[1]!.files[0]!.size = null;
    const view = buildPictureView(poster, {
      fileUrl,
      sizes: "50vw",
      materializedOnly: true,
    });
    expect(view?.sources).toEqual([]);
    expect(view?.img.src).toBe(`/media/public/${TEST_ASSET_ID}/poster.jpg`);
    expect(view?.img.sizes).toBe("50vw");
  });
});
