import type {
  MediaAudioEntry,
  MediaAudioVariant,
  MediaImageFormatSet,
  MediaImageSet,
  MediaManifest,
  MediaVideoEntry,
  MediaVideoVariant,
} from "./media-manifest";

export type ImageLoading = "eager" | "lazy";
export type ImageDecoding = "async" | "sync" | "auto";
export type ImageFetchPriority = "high" | "low" | "auto";

/** The capability URL scope already rendered for a media element or page. */
export type MediaUrlScope =
  | { visibility: "public" }
  | { visibility: "private"; capability: string };

export function mediaFileUrl(scope: MediaUrlScope, assetId: string, file: string): string {
  if (scope.visibility === "public") {
    return `/media/public/${assetId}/${file}`;
  }
  return `/media/private/${assetId}/${file}?cap=${encodeURIComponent(scope.capability)}`;
}

/** Build a pure file-URL callback that reuses an existing capability scope. */
export function mediaFileUrlBuilder(
  scope: MediaUrlScope,
  assetId: string,
): (file: string) => string {
  return (file) => mediaFileUrl(scope, assetId, file);
}

export interface PictureSourceView {
  type: string;
  srcSet: string;
  sizes: string;
}

export interface PictureImageView {
  sources: PictureSourceView[];
  img: {
    src: string;
    srcSet: string;
    sizes: string;
    width: number;
    height: number;
  };
}

export interface MediaDeliveryOptions {
  /** Build the URL for one file of this asset (public or capability-scoped private). */
  fileUrl: (file: string) => string;
  /** HTML sizes attribute for responsive image sources; defaults to 100vw. */
  sizes?: string;
  alt?: string;
  loading?: ImageLoading;
  decoding?: ImageDecoding;
}

export interface ImageDeliveryView {
  kind: "image";
  picture: PictureImageView | null;
  alt: string;
  loading: ImageLoading;
  decoding: ImageDecoding;
  width: number | null;
  height: number | null;
}

export interface VideoSourceView {
  variant: MediaVideoVariant;
  file: string;
  url: string;
  /** Container MIME only; logical codec labels never enter HTML codec parameters. */
  type: string;
}

export interface VideoDeliveryView {
  kind: "video";
  status: "ready" | "processing" | "failed";
  sources: VideoSourceView[];
  poster: PictureImageView | null;
  posterJpegUrl: string | null;
  entries: MediaVideoEntry[];
  width: number | null;
  height: number | null;
  durationMs: number | null;
  size: number | null;
  hasPending: boolean;
}

export interface AudioSourceView {
  variant: MediaAudioVariant;
  file: string;
  url: string;
  /** Container MIME only; logical codec labels never enter HTML codec parameters. */
  type: string;
}

export interface AudioDeliveryView {
  kind: "audio";
  status: "ready" | "processing" | "failed";
  sources: AudioSourceView[];
  entries: MediaAudioEntry[];
  durationMs: number | null;
  size: number | null;
  hasPending: boolean;
}

export interface DocumentDeliveryView {
  kind: "document";
  file: string;
  url: string;
  mime: string;
  size: number;
  originalName: string;
}

export type MediaDeliveryView =
  | ImageDeliveryView
  | VideoDeliveryView
  | AudioDeliveryView
  | DocumentDeliveryView;

export type BackgroundDeliveryView = ImageDeliveryView | VideoDeliveryView;

/** Title-row badge text for derivative-processing state, or null when settled. */
export function mediaDerivativeBadge(view: MediaDeliveryView | null): string | null {
  if (!view || (view.kind !== "video" && view.kind !== "audio")) return null;
  if (view.status === "processing") return "Processing";
  if (view.status === "failed") return "Failed";
  if (view.hasPending) return "Optimizing";
  return null;
}

interface PictureOptions {
  fileUrl: (file: string) => string;
  sizes: string;
  materializedOnly?: boolean;
}

interface PictureFormat {
  format: MediaImageFormatSet;
  files: MediaImageFormatSet["files"];
}

function usableFormats(imageSet: MediaImageSet, materializedOnly: boolean): PictureFormat[] {
  const formats: PictureFormat[] = [];
  for (const format of imageSet.formats) {
    const files = materializedOnly
      ? format.files.filter((entry) => entry.size !== null)
      : format.files;
    if (files.length === 0) continue;
    formats.push({ format, files });
  }
  return formats;
}

function srcSetFor(files: MediaImageFormatSet["files"], fileUrl: (file: string) => string): string {
  return files.map((entry) => `${fileUrl(entry.file)} ${entry.width}w`).join(", ");
}

/**
 * Build the responsive <picture> descriptors for an image or poster set. The
 * plan is delivered in AVIF → WebP → JPEG order; the final usable format is
 * the <img> fallback. Poster callers pass materializedOnly so unready (size
 * null) poster files never become source URLs.
 */
export function buildPictureView(
  imageSet: MediaImageSet,
  options: PictureOptions,
): PictureImageView | null {
  const formats = usableFormats(imageSet, Boolean(options.materializedOnly));
  const fallback = formats[formats.length - 1];
  if (!fallback) return null;
  const fallbackFile = fallback.files[fallback.files.length - 1];
  if (!fallbackFile) return null;
  const sources: PictureSourceView[] = formats.slice(0, -1).map(({ format, files }) => ({
    type: format.mime,
    srcSet: srcSetFor(files, options.fileUrl),
    sizes: options.sizes,
  }));
  return {
    sources,
    img: {
      src: options.fileUrl(fallbackFile.file),
      srcSet: srcSetFor(fallback.files, options.fileUrl),
      sizes: options.sizes,
      width: fallbackFile.width,
      height: fallbackFile.height,
    },
  };
}

function buildPoster(
  posterSet: MediaImageSet | undefined,
  options: { fileUrl: (file: string) => string; sizes: string },
): { poster: PictureImageView | null; jpegUrl: string | null } {
  if (!posterSet) return { poster: null, jpegUrl: null };
  const jpegFormat = posterSet.formats.find((format) => format.format === "jpg");
  const jpegFile = jpegFormat?.files.find((entry) => entry.size !== null);
  if (!jpegFile) return { poster: null, jpegUrl: null };
  const poster = buildPictureView(posterSet, {
    fileUrl: options.fileUrl,
    sizes: options.sizes,
    materializedOnly: true,
  });
  if (!poster) return { poster: null, jpegUrl: null };
  return { poster, jpegUrl: options.fileUrl(jpegFile.file) };
}

function derivativeStatus(entries: ReadonlyArray<{ status: string }>): {
  status: "ready" | "processing" | "failed";
  hasPending: boolean;
} {
  const hasReady = entries.some((entry) => entry.status === "ready");
  const hasPending = entries.some(
    (entry) => entry.status === "pending" || entry.status === "running",
  );
  if (hasReady) return { status: "ready", hasPending };
  if (hasPending) return { status: "processing", hasPending: true };
  return { status: "failed", hasPending: false };
}

/** Map a plan-derived manifest into the pure view model used by delivery components. */
export function buildMediaDelivery(
  manifest: MediaManifest,
  options: MediaDeliveryOptions,
): MediaDeliveryView {
  const sizes = options.sizes ?? "100vw";
  switch (manifest.kind) {
    case "image": {
      const picture = manifest.image
        ? buildPictureView(manifest.image, { fileUrl: options.fileUrl, sizes })
        : null;
      return {
        kind: "image",
        picture,
        alt: options.alt ?? "",
        loading: options.loading ?? "lazy",
        decoding: options.decoding ?? "async",
        width: manifest.width,
        height: manifest.height,
      };
    }
    case "video": {
      const entries = manifest.video ?? [];
      const readyEntries = entries.filter((entry) => entry.status === "ready");
      const sources: VideoSourceView[] = readyEntries.map((entry) => ({
        variant: entry.variant,
        file: entry.file,
        url: options.fileUrl(entry.file),
        type: entry.mime,
      }));
      const { poster, jpegUrl } = buildPoster(manifest.poster, {
        fileUrl: options.fileUrl,
        sizes,
      });
      const primary = readyEntries[0];
      const { status, hasPending } = derivativeStatus(entries);
      return {
        kind: "video",
        status,
        sources,
        poster,
        posterJpegUrl: jpegUrl,
        entries,
        width: primary?.width ?? manifest.width,
        height: primary?.height ?? manifest.height,
        durationMs: primary?.durationMs ?? manifest.durationMs,
        size: primary?.size ?? null,
        hasPending,
      };
    }
    case "audio": {
      const entries = manifest.audio ?? [];
      const readyEntries = entries.filter((entry) => entry.status === "ready");
      const sources: AudioSourceView[] = readyEntries.map((entry) => ({
        variant: entry.variant,
        file: entry.file,
        url: options.fileUrl(entry.file),
        type: entry.mime,
      }));
      const primary = readyEntries[0];
      const { status, hasPending } = derivativeStatus(entries);
      return {
        kind: "audio",
        status,
        sources,
        entries,
        durationMs: primary?.durationMs ?? manifest.durationMs,
        size: primary?.size ?? null,
        hasPending,
      };
    }
    case "document": {
      const file = `original.${manifest.ext}`;
      return {
        kind: "document",
        file,
        url: options.fileUrl(file),
        mime: manifest.mime,
        size: manifest.size,
        originalName: manifest.originalName,
      };
    }
  }
}
