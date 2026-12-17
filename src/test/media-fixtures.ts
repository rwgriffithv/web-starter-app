import type { MediaImageSet, MediaManifest } from "@/lib/media-client";

export const TEST_ASSET_ID = "a".repeat(64);
export const TEST_BLOB_ID = "b".repeat(64);

export function testImageSet(
  widths: Array<{ name: string; width: number; height: number; size?: number | null }>,
): MediaImageSet {
  const formats: Array<"avif" | "webp" | "jpg"> = ["avif", "webp", "jpg"];
  const mimes = { avif: "image/avif", webp: "image/webp", jpg: "image/jpeg" } as const;
  return {
    formats: formats.map((format) => ({
      format,
      mime: mimes[format],
      files: widths.map((entry) => ({
        file: `${entry.name}.${format}`,
        width: entry.width,
        height: entry.height,
        size:
          entry.size === undefined
            ? format === "jpg"
              ? entry.width * 10
              : null
            : entry.size,
      })),
    })),
  };
}

export function testPosterSet(size: number | null = 6): MediaImageSet {
  const formats: Array<"avif" | "webp" | "jpg"> = ["avif", "webp", "jpg"];
  const mimes = { avif: "image/avif", webp: "image/webp", jpg: "image/jpeg" } as const;
  return {
    formats: formats.map((format) => ({
      format,
      mime: mimes[format],
      files: [
        {
          file: `poster.${format}`,
          width: 640,
          height: 360,
          size,
        },
      ],
    })),
  };
}

export function testImageManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: TEST_ASSET_ID,
    blobId: TEST_BLOB_ID,
    originalName: "photo.png",
    kind: "image",
    mime: "image/png",
    ext: "png",
    size: 1000,
    width: 1280,
    height: 720,
    durationMs: null,
    image: testImageSet([
      { name: "sm", width: 640, height: 360 },
      { name: "lg", width: 1280, height: 720 },
    ]),
    ...overrides,
  };
}

export function testVideoManifest(
  statuses: { av1?: "pending" | "running" | "ready" | "failed"; h264?: "pending" | "running" | "ready" | "failed" } = {},
  overrides: Partial<MediaManifest> = {},
): MediaManifest {
  const av1 = statuses.av1 ?? "ready";
  const h264 = statuses.h264 ?? "ready";
  const readyFields = (ready: boolean) =>
    ready
      ? { width: 1280, height: 720, durationMs: 5000, size: 1234 }
      : { width: null, height: null, durationMs: null, size: null };
  return {
    assetId: TEST_ASSET_ID,
    blobId: TEST_BLOB_ID,
    originalName: "clip.mp4",
    kind: "video",
    mime: "video/mp4",
    ext: "mp4",
    size: 10000,
    width: 1920,
    height: 1080,
    durationMs: 5000,
    poster: testPosterSet(),
    video: [
      {
        variant: "av1",
        file: "av1.webm",
        format: "webm",
        mime: "video/webm",
        videoCodec: "av1",
        audioCodec: "opus",
        ...readyFields(av1 === "ready"),
        status: av1,
      },
      {
        variant: "h264",
        file: "h264.mp4",
        format: "mp4",
        mime: "video/mp4",
        videoCodec: "h264",
        audioCodec: "aac",
        ...readyFields(h264 === "ready"),
        status: h264,
      },
    ],
    ...overrides,
  };
}

export function testAudioManifest(
  statuses: { opus?: "pending" | "running" | "ready" | "failed"; aac?: "pending" | "running" | "ready" | "failed" } = {},
  overrides: Partial<MediaManifest> = {},
): MediaManifest {
  const opus = statuses.opus ?? "ready";
  const aac = statuses.aac ?? "ready";
  const readyFields = (ready: boolean) =>
    ready ? { durationMs: 12000, size: 900 } : { durationMs: null, size: null };
  return {
    assetId: TEST_ASSET_ID,
    blobId: TEST_BLOB_ID,
    originalName: "track.mp3",
    kind: "audio",
    mime: "audio/mpeg",
    ext: "mp3",
    size: 3000,
    width: null,
    height: null,
    durationMs: 12000,
    audio: [
      {
        variant: "opus",
        file: "opus.opus",
        format: "opus",
        mime: "audio/ogg",
        codec: "opus",
        ...readyFields(opus === "ready"),
        status: opus,
      },
      {
        variant: "aac",
        file: "aac.m4a",
        format: "m4a",
        mime: "audio/mp4",
        codec: "aac",
        ...readyFields(aac === "ready"),
        status: aac,
      },
    ],
    ...overrides,
  };
}

export function testDocumentManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: TEST_ASSET_ID,
    blobId: TEST_BLOB_ID,
    originalName: "report.pdf",
    kind: "document",
    mime: "application/pdf",
    ext: "pdf",
    size: 42,
    width: null,
    height: null,
    durationMs: null,
    ...overrides,
  };
}
