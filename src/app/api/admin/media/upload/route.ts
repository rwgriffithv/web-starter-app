import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  pickImageVariantFile,
  setBackground,
  type BackgroundKind,
} from "@/lib/backgrounds";
import {
  MediaServiceError,
  deleteMedia,
  getMediaSettings,
  mediaUploadTimeoutMs,
  uploadMedia,
} from "@/lib/media-client";
import { logOriginRejection, logServerFailure } from "@/lib/observability";
import { isCrossOriginRequest } from "@/lib/same-origin";

const GIF_REJECTED =
  "GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4/WebM for video.";

function uploadErrorMessage(error: MediaServiceError): string {
  switch (error.status) {
    case 0:
      return error.timedOut
        ? "The media service did not respond in time. The upload may have completed; refresh to check."
        : "The media service is unavailable. Try again shortly.";
    case 413:
      return "The file is too large.";
    case 415:
      return "Unsupported image or video type.";
    case 422:
      // 422 covers oversized images and videos the server could not decode.
      return error.body.includes("video_decode_failed")
        ? "The video could not be processed. Check that it plays correctly and try again."
        : "The image dimensions are too large.";
    case 429:
      return "Too many uploads. Try again later.";
    case 503:
      // Media processing is temporarily unavailable (for example, the video
      // pipeline is not installed on the server).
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

    const kind: BackgroundKind = media.kind;
    const file =
      kind === "image"
        ? (pickImageVariantFile(settings?.variants ?? []) ?? `original.${media.ext}`)
        : `original.${media.ext}`;
    try {
      await setBackground(target === "home" ? HOME_BACKGROUND_KEY : ADMIN_BACKGROUND_KEY, {
        mediaId: media.id,
        file,
        kind,
        mime: media.mime,
      });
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
    return NextResponse.json({ mediaId: media.id, file, kind, mime: media.mime });
  } catch (error) {
    if (error instanceof MediaServiceError) {
      const status = error.status >= 400 && error.status < 500 ? error.status : 502;
      return NextResponse.json({ error: uploadErrorMessage(error) }, { status });
    }
    logServerFailure("background upload", error);
    return NextResponse.json({ error: "upload_failed" }, { status: 502 });
  }
}
