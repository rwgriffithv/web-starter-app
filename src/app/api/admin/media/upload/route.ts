import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  setBackground,
} from "@/lib/backgrounds";
import {
  MediaServiceError,
  deleteMedia,
  getMediaSettings,
  mediaServiceErrorCode,
  mediaUploadTimeoutMs,
  uploadMedia,
} from "@/lib/media-client";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";

const GIF_REJECTED =
  "GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
const SVG_REJECTED =
  "SVG is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
const UNSUPPORTED_TYPE =
  "Unsupported media type. Use JPEG, PNG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";

function uploadErrorMessage(error: MediaServiceError): string {
  const code = mediaServiceErrorCode(error);
  switch (error.status) {
    case 0:
      return error.timedOut
        ? "The media service did not respond in time. The upload may have completed; refresh to check."
        : "The media service is unavailable. Try again shortly.";
    case 413:
      return "The file is too large.";
    case 415:
      return UNSUPPORTED_TYPE;
    case 422:
      switch (code) {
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
        default:
          return "The media file could not be processed.";
      }
    case 429:
      return "Too many uploads. Try again later.";
    case 503:
      if (
        code === "video_transcode_queue_full" ||
        code === "audio_transcode_queue_full" ||
        code === "transform_queue_full"
      ) {
        return "Media processing queue is full. Try again later.";
      }
      return "Media processing is unavailable. Try again later.";
    case 507:
      return "Media storage is full.";
    default:
      return "The media service rejected the upload.";
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (isCrossOriginRequest(request)) {
    logOriginRejection("background upload", request);
    return NextResponse.json({ error: "cross_origin_request" }, { status: 403 });
  }

  const url = new URL(request.url);
  const target = url.searchParams.get("target");
  if (target !== "home" && target !== "admin") {
    return NextResponse.json({ error: "invalid_target" }, { status: 400 });
  }

  const rawContentType = request.headers.get("content-type") ?? "application/octet-stream";
  const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";
  if (contentType === "image/gif") {
    return NextResponse.json({ error: GIF_REJECTED }, { status: 415 });
  }
  if (contentType === "image/svg+xml") {
    return NextResponse.json({ error: SVG_REJECTED }, { status: 415 });
  }
  if (!contentType.startsWith("image/") && !contentType.startsWith("video/")) {
    return NextResponse.json({ error: "only images and videos are allowed" }, { status: 415 });
  }
  if (!request.body) {
    return NextResponse.json({ error: "missing_body" }, { status: 400 });
  }

  const filename = url.searchParams.get("filename") || "background";
  const settings = await getMediaSettings().catch((error: unknown) => {
    logServerFailure("upload settings read", error);
    return null;
  });

  try {
    // The media server sniffs the real type; restrict it to what a background
    // can render before anything is committed to storage.
    const media = await uploadMedia(request.body, {
      filename,
      contentType,
      visibility: target === "admin" ? "private" : "public",
      allowedKinds: ["image", "video"],
      timeoutMs: mediaUploadTimeoutMs(settings?.settings.max_upload_mb ?? 100),
    });
    if (media.kind !== "image" && media.kind !== "video") {
      await deleteMedia(media.id).catch(() => undefined);
      return NextResponse.json({ error: "only images and videos are allowed" }, { status: 415 });
    }
    // Defense in depth: the service sniffs the real type, so a mislabeled GIF
    // must be rejected here too (and its reference removed) even if the request
    // header claimed something else.
    if (media.kind === "image" && media.mime === "image/gif") {
      await deleteMedia(media.id).catch(() => undefined);
      return NextResponse.json({ error: GIF_REJECTED }, { status: 415 });
    }

    try {
      await setBackground(
        target === "home" ? HOME_BACKGROUND_KEY : ADMIN_BACKGROUND_KEY,
        media.id,
      );
    } catch (error) {
      // Never leave a dangling reference behind when the app write fails. This
      // only removes the asset just created; shared bytes stay for any other
      // reference and are reclaimed by retention GC.
      await deleteMedia(media.id).catch(() => undefined);
      throw error;
    }

    revalidatePath("/");
    revalidatePath("/admin");
    revalidatePath("/admin/media");
    return NextResponse.json({ mediaId: media.id });
  } catch (error) {
    if (error instanceof MediaServiceError) {
      const status =
        error.status === 507 || (error.status >= 400 && error.status < 500)
          ? error.status
          : 502;
      return NextResponse.json({ error: uploadErrorMessage(error) }, { status });
    }
    logServerFailure("background upload", error);
    return NextResponse.json({ error: "upload_failed" }, { status: 502 });
  }
}
