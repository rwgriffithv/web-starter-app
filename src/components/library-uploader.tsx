"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Upload, type DetailedError } from "tus-js-client";

const ACCEPT = [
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
const TTL_SECONDS = 900;

const KNOWN_UPLOAD_ERROR_CODES = new Set([
  "unauthorized",
  "rate_limited",
  "invalid_request_body",
  "invalid_asset",
  "asset_already_referenced",
  "unsupported_media_type",
  "unsupported_media_kind",
  "invalid_image",
  "image_too_large",
  "video_too_long",
  "video_too_large",
  "video_hdr_unsupported",
  "video_decode_failed",
  "audio_too_long",
  "audio_decode_failed",
  "video_pipeline_unavailable",
  "audio_pipeline_unavailable",
  "image_pipeline_unavailable",
  "video_transcode_queue_full",
  "audio_transcode_queue_full",
  "transform_queue_full",
  "storage_quota_exceeded",
  "payload_too_large",
  "upload_too_large",
]);

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "ogg", "oga", "wav", "m4a", "flac", "weba", "opus"]);
const PROBE_VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov"]);

type UploadState = "idle" | "preparing" | "uploading" | "finalizing" | "error";

interface UploadCapability {
  token: string;
  maxBytes: number;
  exp: number;
  uploadUrl: string;
}

function isUploadCapability(value: unknown): value is UploadCapability {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.token === "string" &&
    typeof candidate.maxBytes === "number" &&
    typeof candidate.exp === "number" &&
    typeof candidate.uploadUrl === "string"
  );
}

function fileExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

type MediaKindHint = "image" | "video" | "audio" | undefined;

function validateAndClassify(file: File): { kind: MediaKindHint } | { error: string } {
  const type = (file.type || "").toLowerCase().split(";")[0]?.trim() ?? "";
  const extension = fileExtension(file.name);
  if (type === "image/gif" || extension === "gif") {
    return {
      error:
        "GIF is not supported. Use PNG, JPEG, WebP, AVIF, MP4, WebM, or audio formats.",
    };
  }
  if (type === "image/svg+xml" || extension === "svg") {
    return {
      error:
        "SVG is not supported. Use PNG, JPEG, WebP, AVIF, MP4, WebM, or audio formats.",
    };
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
  return { error: "Only images, videos, and audio files can be added to the library." };
}

function friendlyError(code: string | undefined): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "rate_limited":
      return "Too many uploads. Try again in a minute.";
    case "invalid_request_body":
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
    case "storage_quota_exceeded":
      return "Media storage is full.";
    case "payload_too_large":
    case "upload_too_large":
      return "The file is larger than the current upload limit.";
    case "asset_already_referenced":
      return "That asset is already published by another reference.";
    case "invalid_asset":
      return "Only private images, videos, and audio files can be added to the library.";
    default:
      return "The upload could not be completed. Try again.";
  }
}

function errorCodeFromBody(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const raw = String((parsed as { error?: unknown }).error ?? "");
      const code = raw.trim().split(/[\s:]/, 1)[0];
      if (code && KNOWN_UPLOAD_ERROR_CODES.has(code)) return code;
    }
  } catch {
    // Non-JSON bodies are token-scanned below.
  }
  for (const token of body.split(/[^a-z0-9_]+/)) {
    if (KNOWN_UPLOAD_ERROR_CODES.has(token)) return token;
  }
  return undefined;
}

function isDetailedError(error: Error): error is DetailedError {
  return "originalResponse" in error && "originalRequest" in error;
}

function uploadErrorCode(error: Error): string | undefined {
  const body = isDetailedError(error) ? (error.originalResponse?.getBody() ?? "") : "";
  return errorCodeFromBody(body) ?? errorCodeFromBody(error.message);
}

export function LibraryUploader() {
  const [state, setState] = useState<UploadState>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function upload(file: File): Promise<void> {
    const classified = validateAndClassify(file);
    if ("error" in classified) {
      setState("error");
      setError(classified.error);
      return;
    }
    const kind = classified.kind;

    setState("preparing");
    setProgress(0);
    setError(null);

    let capability: UploadCapability;
    try {
      const response = await fetch("/api/admin/media/upload-capability", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          maxBytes: file.size,
          visibility: "private",
          ...(kind === undefined ? {} : { kind }),
          ttl: TTL_SECONDS,
        }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok || !isUploadCapability(payload)) {
        const code =
          typeof payload === "object" && payload !== null && "error" in payload
            ? String((payload as { error?: unknown }).error)
            : undefined;
        setState("error");
        setError(friendlyError(code));
        return;
      }
      capability = payload;
    } catch {
      setState("error");
      setError("The upload capability service is unavailable.");
      return;
    }

    if (file.size > capability.maxBytes) {
      setState("error");
      setError("The file is larger than the current upload limit.");
      return;
    }

    setState("uploading");
    const uploader = new Upload(file, {
      endpoint: capability.uploadUrl,
      headers: { Authorization: `Upload ${capability.token}` },
      metadata: {
        filename: file.name,
        visibility: "private",
        ...(kind === undefined ? {} : { kind }),
      },
      uploadSize: file.size,
      retryDelays: [0, 1000, 3000, 5000],
      removeFingerprintOnSuccess: true,
      onProgress(bytesSent, bytesTotal) {
        if (bytesTotal > 0) setProgress(Math.round((bytesSent / bytesTotal) * 100));
      },
      async onSuccess({ lastResponse }) {
        const assetId = lastResponse.getHeader("x-media-asset-id");
        if (!assetId) {
          setState("error");
          setError("The media service did not return the created asset.");
          return;
        }
        setState("finalizing");
        try {
          const response = await fetch("/api/admin/media/finalize", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ assetId, target: "library" }),
          });
          const payload: unknown = await response.json().catch(() => null);
          if (!response.ok) {
            const code =
              typeof payload === "object" && payload !== null && "error" in payload
                ? String((payload as { error?: unknown }).error)
                : undefined;
            setState("error");
            setError(friendlyError(code));
            return;
          }
          setState("idle");
          setProgress(0);
          if (inputRef.current) inputRef.current.value = "";
          router.refresh();
        } catch {
          setState("error");
          setError("The upload finished but publishing it failed. Try the upload again.");
        }
      },
      onError(uploadError) {
        const code = uploadErrorCode(uploadError);
        setState("error");
        setError(friendlyError(code));
      },
    });
    uploader.start();
  }

  return (
    <div style={{ marginBottom: "1rem" }}>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        disabled={state !== "idle" && state !== "error"}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
        style={{ fontSize: "0.85rem" }}
      />
      {state === "preparing" && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.4rem" }}>
          Preparing upload…
        </p>
      )}
      {state === "uploading" && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.4rem" }}>
          Uploading… {progress}%
        </p>
      )}
      {state === "finalizing" && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.4rem" }}>
          Publishing to the library…
        </p>
      )}
      {state === "error" && (
        <p style={{ fontSize: "0.8rem", color: "#c0392b", marginTop: "0.4rem" }}>{error}</p>
      )}
    </div>
  );
}
