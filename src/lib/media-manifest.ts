import {
  isArrayOf,
  isFiniteNumber,
  isRecord,
  isString,
} from "./guards";

export type MediaKind = "image" | "video" | "audio" | "document";
export type MediaVisibility = "public" | "private";

export type MediaDerivativeStatus = "pending" | "running" | "ready" | "failed";
export type MediaImageFormat = "avif" | "webp" | "jpg";
export type MediaVideoVariant = "av1" | "h264";
export type MediaAudioVariant = "opus" | "aac";

export interface MediaImageFileEntry {
  file: string;
  width: number;
  height: number;
  size: number | null;
}

export interface MediaImageFormatSet {
  format: MediaImageFormat;
  mime: string;
  files: MediaImageFileEntry[];
}

export interface MediaImageSet {
  formats: MediaImageFormatSet[];
}

export interface MediaVideoEntry {
  variant: MediaVideoVariant;
  file: string;
  format: "webm" | "mp4";
  mime: string;
  videoCodec: MediaVideoVariant;
  audioCodec: "opus" | "aac" | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  size: number | null;
  status: MediaDerivativeStatus;
}

export interface MediaAudioEntry {
  variant: MediaAudioVariant;
  file: string;
  format: "opus" | "m4a";
  mime: string;
  codec: MediaAudioVariant;
  durationMs: number | null;
  size: number | null;
  status: MediaDerivativeStatus;
}

export interface MediaManifest {
  assetId: string;
  blobId: string;
  originalName: string;
  kind: MediaKind;
  mime: string;
  ext: string;
  size: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  image?: MediaImageSet;
  poster?: MediaImageSet;
  video?: MediaVideoEntry[];
  audio?: MediaAudioEntry[];
}

export interface MediaManifestBatch {
  items: MediaManifest[];
}

export const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio", "document"];
export const MEDIA_VISIBILITIES: readonly MediaVisibility[] = ["public", "private"];
export const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;
/** Maximum asset ids accepted by one manifest or status batch request. */
export const MAX_MEDIA_MANIFEST_BATCH_IDS = 256;

const DERIVATIVE_STATUSES: readonly MediaDerivativeStatus[] = [
  "pending",
  "running",
  "ready",
  "failed",
];
const MEDIA_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MEDIA_IMAGE_VARIANT_PATTERN = /^[a-z][a-z0-9_-]*$/;
const MEDIA_EXT_PATTERN = /^[a-z0-9]{1,16}$/;
const IMAGE_FORMAT_MIME: Record<MediaImageFormat, string> = {
  avif: "image/avif",
  webp: "image/webp",
  jpg: "image/jpeg",
};
const IMAGE_FORMATS: readonly MediaImageFormat[] = ["avif", "webp", "jpg"];
const VIDEO_VARIANTS: readonly MediaVideoVariant[] = ["av1", "h264"];
const AUDIO_VARIANTS: readonly MediaAudioVariant[] = ["opus", "aac"];

export function isNonNegativeInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value > 0;
}

function isMediaDerivativeStatus(value: unknown): value is MediaDerivativeStatus {
  return isString(value) && DERIVATIVE_STATUSES.includes(value as MediaDerivativeStatus);
}

function isMediaVideoVariant(value: unknown): value is MediaVideoVariant {
  return isString(value) && VIDEO_VARIANTS.includes(value as MediaVideoVariant);
}

function isMediaAudioVariant(value: unknown): value is MediaAudioVariant {
  return isString(value) && AUDIO_VARIANTS.includes(value as MediaAudioVariant);
}

function isMediaImageFileEntry(value: unknown): value is MediaImageFileEntry {
  if (!isRecord(value)) return false;
  return (
    isString(value.file) &&
    MEDIA_FILE_PATTERN.test(value.file) &&
    isPositiveInteger(value.width) &&
    isPositiveInteger(value.height) &&
    (value.size === null || isNonNegativeInteger(value.size))
  );
}

function imageVariantStem(file: string, format: MediaImageFormat): string | null {
  if (!MEDIA_FILE_PATTERN.test(file)) return null;
  const suffix = `.${format}`;
  if (!file.endsWith(suffix)) return null;
  const stem = file.slice(0, -suffix.length);
  return MEDIA_IMAGE_VARIANT_PATTERN.test(stem) ? stem : null;
}

function isMediaImageSet(value: unknown, poster: boolean): value is MediaImageSet {
  if (!isRecord(value) || !Array.isArray(value.formats)) return false;
  if (value.formats.length !== IMAGE_FORMATS.length) return false;
  let expectedStems: string[] | null = null;
  let expectedWidths: number[] | null = null;
  let expectedHeights: number[] | null = null;
  for (let index = 0; index < IMAGE_FORMATS.length; index += 1) {
    const format = IMAGE_FORMATS[index];
    const set = value.formats[index];
    if (format === undefined || !isRecord(set)) return false;
    if (
      set.format !== format ||
      set.mime !== IMAGE_FORMAT_MIME[format] ||
      !Array.isArray(set.files) ||
      set.files.length === 0 ||
      !isArrayOf(set.files, isMediaImageFileEntry)
    ) {
      return false;
    }
    if (poster && set.files.length !== 1) return false;
    if (expectedStems && set.files.length !== expectedStems.length) return false;
    const stems: string[] = [];
    const widths: number[] = [];
    const heights: number[] = [];
    const seenStems = new Set<string>();
    let previousWidth = 0;
    for (let fileIndex = 0; fileIndex < set.files.length; fileIndex += 1) {
      const entry = set.files[fileIndex]!;
      if (entry.width <= previousWidth) return false;
      previousWidth = entry.width;
      const stem = imageVariantStem(entry.file, format);
      if (stem === null) return false;
      if (poster) {
        if (stem !== "poster") return false;
      } else {
        if (stem === "poster" || seenStems.has(stem)) return false;
        if (expectedStems && stem !== expectedStems[fileIndex]) return false;
      }
      if (
        expectedWidths &&
        expectedHeights &&
        (entry.width !== expectedWidths[fileIndex] || entry.height !== expectedHeights[fileIndex])
      ) {
        return false;
      }
      seenStems.add(stem);
      stems.push(stem);
      widths.push(entry.width);
      heights.push(entry.height);
    }
    if (!expectedStems) {
      expectedStems = stems;
      expectedWidths = widths;
      expectedHeights = heights;
    }
  }
  return true;
}

function isMediaVideoEntry(value: unknown): value is MediaVideoEntry {
  if (!isRecord(value) || !isMediaVideoVariant(value.variant)) return false;
  const format = value.variant === "av1" ? "webm" : "mp4";
  const file = value.variant === "av1" ? "av1.webm" : "h264.mp4";
  const mime = value.variant === "av1" ? "video/webm" : "video/mp4";
  const expectedAudio = value.variant === "av1" ? "opus" : "aac";
  if (
    value.file !== file ||
    value.format !== format ||
    value.mime !== mime ||
    value.videoCodec !== value.variant ||
    !(value.audioCodec === null || value.audioCodec === expectedAudio) ||
    !(value.width === null || isPositiveInteger(value.width)) ||
    !(value.height === null || isPositiveInteger(value.height)) ||
    !(value.durationMs === null || isNonNegativeInteger(value.durationMs)) ||
    !(value.size === null || isNonNegativeInteger(value.size)) ||
    !isMediaDerivativeStatus(value.status)
  ) {
    return false;
  }
  if (value.status === "ready") {
    return (
      isPositiveInteger(value.width) &&
      isPositiveInteger(value.height) &&
      isNonNegativeInteger(value.durationMs) &&
      isNonNegativeInteger(value.size)
    );
  }
  return true;
}

function isMediaAudioEntry(value: unknown): value is MediaAudioEntry {
  if (!isRecord(value) || !isMediaAudioVariant(value.variant)) return false;
  const format = value.variant === "opus" ? "opus" : "m4a";
  const file = value.variant === "opus" ? "opus.opus" : "aac.m4a";
  const mime = value.variant === "opus" ? "audio/ogg" : "audio/mp4";
  if (
    value.file !== file ||
    value.format !== format ||
    value.mime !== mime ||
    value.codec !== value.variant ||
    !(value.durationMs === null || isNonNegativeInteger(value.durationMs)) ||
    !(value.size === null || isNonNegativeInteger(value.size)) ||
    !isMediaDerivativeStatus(value.status)
  ) {
    return false;
  }
  if (value.status === "ready") {
    return isNonNegativeInteger(value.durationMs) && isNonNegativeInteger(value.size);
  }
  return true;
}

export function isMediaManifest(value: unknown): value is MediaManifest {
  if (!isRecord(value)) return false;
  if (
    !isString(value.assetId) ||
    !MEDIA_ID_PATTERN.test(value.assetId) ||
    !isString(value.blobId) ||
    !MEDIA_ID_PATTERN.test(value.blobId) ||
    !isString(value.originalName) ||
    !isString(value.kind) ||
    !MEDIA_KINDS.includes(value.kind as MediaKind) ||
    !isString(value.mime) ||
    !isString(value.ext) ||
    !MEDIA_EXT_PATTERN.test(value.ext) ||
    !isNonNegativeInteger(value.size) ||
    !(value.width === null || isPositiveInteger(value.width)) ||
    !(value.height === null || isPositiveInteger(value.height)) ||
    !(value.durationMs === null || isNonNegativeInteger(value.durationMs))
  ) {
    return false;
  }
  const hasImage = value.image !== undefined;
  const hasPoster = value.poster !== undefined;
  const hasVideo = value.video !== undefined;
  const hasAudio = value.audio !== undefined;
  if (hasImage && !isMediaImageSet(value.image, false)) return false;
  if (hasPoster && !isMediaImageSet(value.poster, true)) return false;
  if (
    hasVideo &&
    (!Array.isArray(value.video) ||
      value.video.length !== 2 ||
      !isArrayOf(value.video, isMediaVideoEntry) ||
      value.video[0]?.variant !== "av1" ||
      value.video[1]?.variant !== "h264" ||
      (value.video[0]?.audioCodec === null) !== (value.video[1]?.audioCodec === null))
  ) {
    return false;
  }
  if (
    hasAudio &&
    (!Array.isArray(value.audio) ||
      value.audio.length !== 2 ||
      !isArrayOf(value.audio, isMediaAudioEntry) ||
      value.audio[0]?.variant !== "opus" ||
      value.audio[1]?.variant !== "aac")
  ) {
    return false;
  }
  switch (value.kind) {
    case "image":
      return hasImage && !hasPoster && !hasVideo && !hasAudio;
    case "video":
      return hasPoster && hasVideo && !hasImage && !hasAudio;
    case "audio":
      return hasAudio && !hasImage && !hasPoster && !hasVideo;
    case "document":
      return !hasImage && !hasPoster && !hasVideo && !hasAudio;
    default:
      return false;
  }
}

export function isMediaManifestBatch(value: unknown): value is MediaManifestBatch {
  return isRecord(value) && isArrayOf(value.items, isMediaManifest);
}
