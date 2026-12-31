import type { MediaKind } from "@/lib/media-manifest";

export const PICKER_ACCEPT =
  "image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm,video/quicktime";

export const LIBRARY_ACCEPT = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/webm",
  "audio/flac",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".avif",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".ogg",
  ".oga",
  ".opus",
  ".wav",
  ".m4a",
  ".flac",
  ".weba",
].join(",");

export const GIF_PICKER_REJECTED =
  "GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
export const SVG_PICKER_REJECTED =
  "SVG is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
export const PICKER_UNSUPPORTED_TYPE = "Only images and videos are allowed.";

export const GIF_LIBRARY_REJECTED =
  "GIF is not supported. Use PNG, JPEG, WebP, AVIF, MP4, WebM, or audio formats.";
export const SVG_LIBRARY_REJECTED =
  "SVG is not supported. Use PNG, JPEG, WebP, AVIF, MP4, WebM, or audio formats.";
export const LIBRARY_UNSUPPORTED_TYPE =
  "Only images, videos, and audio files can be added to the library.";

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "ogg", "oga", "wav", "m4a", "flac", "weba", "opus"]);
const PROBE_VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov"]);

export type MediaKindHint = "image" | "video" | "audio" | undefined;

export function fileExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function validateAndClassifyLibraryFile(
  file: File,
): { kind: MediaKindHint } | { error: string } {
  const type = (file.type || "").toLowerCase().split(";")[0]?.trim() ?? "";
  const extension = fileExtension(file.name);
  if (type === "image/gif" || extension === "gif") {
    return { error: GIF_LIBRARY_REJECTED };
  }
  if (type === "image/svg+xml" || extension === "svg") {
    return { error: SVG_LIBRARY_REJECTED };
  }
  if (type.startsWith("image/") || IMAGE_EXTENSIONS.has(extension)) {
    return { kind: "image" };
  }
  if (type.startsWith("audio/") || AUDIO_EXTENSIONS.has(extension)) {
    return { kind: "audio" };
  }
  if (PROBE_VIDEO_EXTENSIONS.has(extension)) {
    // MP4/WebM/MOV containers may hold video or audio-only streams; let the
    // media service probe resolve the kind instead of claiming one here.
    return { kind: undefined };
  }
  if (type.startsWith("video/")) {
    return { kind: undefined };
  }
  return { error: LIBRARY_UNSUPPORTED_TYPE };
}

export function friendlyLibraryUploadError(
  code: string | undefined,
  visibility: "public" | "private",
): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "rate_limited":
      return "Too many uploads. Try again in a minute.";
    case "invalid_request_body":
    case "validation_error":
      return "The upload request was rejected. Check the file and try again.";
    case "capability_invalid":
      return "The upload authorization is invalid. Refresh and try again.";
    case "capability_expired":
      return "The upload authorization expired. Select the file again to retry.";
    case "capability_ttl_too_short":
      return "The upload session could not be authorized. Try again.";
    case "binding_mismatch":
      return "The upload does not match its authorization. Select the file again to retry.";
    case "upload_not_found":
      return "The upload session is no longer available. Select the file again to retry.";
    case "upload_claim_mismatch":
      return "The upload session could not be restored. Select the file again to retry.";
    case "offset_mismatch":
      return "The upload progress was out of sync. Try again.";
    case "upload_incomplete":
      return "The upload is incomplete. Try again.";
    case "upload_finishing":
      return "The upload is still being processed. Refresh to check.";
    case "upload_terminal":
      return "The upload ended and cannot be resumed. Select the file again to retry.";
    case "upload_expired":
      return "The upload session expired. Select the file again to retry.";
    case "length_required":
      return "The file size could not be determined. Select the file again to retry.";
    case "length_exceeds_limit":
    case "payload_too_large":
    case "upload_too_large":
      return "The file is larger than the current upload limit.";
    case "chunk_hash_mismatch":
      return "The upload could not be verified. Try again.";
    case "lock_busy":
    case "storage_unavailable":
      return "The media upload service is busy. Try again shortly.";
    case "auth_unavailable":
      return "Upload authorization is temporarily unavailable. Try again shortly.";
    case "upload_capability_failed":
      return "The upload capability service is unavailable. Try again shortly.";
    case "storage_full":
    case "storage_quota_exceeded":
      return "Media storage is full.";
    case "network_error":
      return "Network error while uploading. Check your connection and try again.";
    case "timeout":
      return "The upload exceeded the server-enforced upload time limit. Refresh to check before retrying.";
    case "upload_aborted":
      return "The upload was cancelled.";
    case "crypto_unavailable":
      return "This browser could not verify the upload. Try a different browser.";
    case "unsupported_media_type":
      return "That file type is not supported by the upload policy.";
    case "unsupported_media_kind":
      return "That file does not match the selected media kind.";
    case "invalid_image":
      return "The image could not be processed. Check that it is a valid image file.";
    case "image_too_large":
      return "The image dimensions are too large.";
    case "video_too_long":
      return "The video is longer than the configured duration limit.";
    case "video_too_large":
      return "The video dimensions are larger than the configured limit.";
    case "video_hdr_unsupported":
      return "This HDR video needs tone-mapping support that is unavailable on the server.";
    case "video_decode_failed":
      return "The video could not be processed. Check that it plays correctly and try again.";
    case "audio_too_long":
      return "The audio is longer than the configured duration limit.";
    case "audio_decode_failed":
      return "The audio could not be processed. Check that it plays correctly and try again.";
    case "video_pipeline_unavailable":
    case "audio_pipeline_unavailable":
    case "image_pipeline_unavailable":
    case "transform_queue_full":
      return "Media processing is unavailable. Try again later.";
    case "video_transcode_queue_full":
    case "audio_transcode_queue_full":
      return "Media processing queue is full. Try again later.";
    case "asset_already_referenced":
      return "That asset is already published by another reference.";
    case "invalid_tags":
    case "invalid_tag_id":
    case "too_many_tags":
      return "The selected tags are invalid or no longer available.";
    case "finalize_timeout":
      return "The upload timed out while publishing. Refresh to check before retrying.";
    case "invalid_asset":
      return `Only ${visibility} images, videos, and audio files can be added to the library.`;
    default:
      return "The upload could not be completed. Try again.";
  }
}

export function formatUploadTimeout(timeoutMs: number): string {
  if (timeoutMs >= 60_000 && timeoutMs % 60_000 === 0) {
    const minutes = timeoutMs / 60_000;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  if (timeoutMs >= 1000 && timeoutMs % 1000 === 0) {
    const seconds = timeoutMs / 1000;
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  return `${timeoutMs} ms`;
}

export function friendlyPickerFinalizeError(code: string | null): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "cross_origin_request":
      return "The request was rejected.";
    case "asset_not_found":
      return "The uploaded media is no longer available.";
    case "invalid_asset":
      return "The uploaded media does not match this target.";
    case "asset_already_referenced":
      return "That media asset is already referenced.";
    case "invalid_tags":
    case "invalid_tag_id":
    case "too_many_tags":
      return "The selected tags are invalid or no longer available.";
    case "rate_limited":
      return "Too many requests. Try again later.";
    case "finalize_failed":
    case "invalid_visibility":
      return "Publishing the upload failed. Try again.";
    default:
      return "Publishing the upload failed. Try again.";
  }
}

export function friendlyPickerUploadFailure(value: string | null): string | null {
  switch (value) {
    case null:
      return null;
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "cross_origin_request":
      return "The request was rejected.";
    case "invalid_target":
      return "The upload target is invalid.";
    case "missing_body":
      return "The file could not be read. Select it again.";
    case "upload_failed":
      return "Upload failed. Try again.";
    default:
      return value;
  }
}

export function pickerSimpleFileError(file: File): string | null {
  if (file.type === "image/gif") return GIF_PICKER_REJECTED;
  if (file.type === "image/svg+xml") return SVG_PICKER_REJECTED;
  if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
    return PICKER_UNSUPPORTED_TYPE;
  }
  return null;
}

export const LIBRARY_KINDS: readonly MediaKind[] = ["image", "video", "audio"];
