"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
const DEFAULT_MAX_PARALLEL = 3;

const KNOWN_UPLOAD_ERROR_CODES = new Set([
  "unauthorized",
  "rate_limited",
  "too_many_active_uploads",
  "upload_capacity_exhausted",
  "upload_expired",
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

function friendlyError(code: string | undefined, visibility: "public" | "private"): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "rate_limited":
      return "Too many uploads. Try again in a minute.";
    case "too_many_active_uploads":
      return "Too many uploads are already in progress. Wait for one to finish and try again.";
    case "upload_capacity_exhausted":
      return "The media upload service is busy. Try again shortly.";
    case "upload_expired":
      return "The upload session expired. Select the file again to retry.";
    case "invalid_request_body":
      return "The upload request was rejected. Check the file and try again.";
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
    case "finalize_timeout":
      return "The upload timed out while publishing. Refresh to check before retrying.";
    case "invalid_asset":
      return `Only ${visibility} images, videos, and audio files can be added to the library.`;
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

type UploadRowState =
  | { status: "queued" }
  | { status: "preparing" }
  | { status: "uploading"; progress: number }
  | { status: "finalizing" }
  | { status: "error"; error: string };

type UploadRow = { id: number; name: string } & UploadRowState;

interface UploadJob {
  id: number;
  file: File;
  kind: MediaKindHint;
}

export interface LibraryUploaderProps {
  /** Library tab visibility; capability, metadata, and finalize all use it. */
  visibility?: "public" | "private";
  /** Maximum simultaneous uploads for this page/tab; defaults to 3. */
  maxParallel?: number;
}

function normalizeMaxParallel(value: number): number {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_PARALLEL;
}

function rowStatusText(row: UploadRow): string {
  switch (row.status) {
    case "queued":
      return "Queued";
    case "preparing":
      return "Preparing";
    case "uploading":
      return `Uploading… ${row.progress}%`;
    case "finalizing":
      return "Publishing…";
    case "error":
      return row.error;
  }
}

export function LibraryUploader({
  visibility = "private",
  maxParallel = DEFAULT_MAX_PARALLEL,
}: LibraryUploaderProps) {
  const [rows, setRows] = useState<UploadRow[]>([]);
  const queueRef = useRef<UploadJob[]>([]);
  const activeCountRef = useRef(0);
  const nextIdRef = useRef(1);
  const aliveRef = useRef(true);
  const activeUploadersRef = useRef<Set<Upload>>(new Set());
  const controllersRef = useRef<Set<AbortController>>(new Set());
  const router = useRouter();
  const parallelLimit = normalizeMaxParallel(maxParallel);

  useEffect(() => {
    const controllers = controllersRef.current;
    const uploaders = activeUploadersRef.current;
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      for (const uploader of uploaders) {
        try {
          uploader.abort(true);
        } catch {
          // Best-effort abort when leaving the page.
        }
      }
      uploaders.clear();
    };
  }, []);

  function setRowState(id: number, state: UploadRowState): void {
    if (!aliveRef.current) return;
    setRows((current) =>
      current.map((row): UploadRow => {
        if (row.id !== id) return row;
        switch (state.status) {
          case "queued":
            return { id: row.id, name: row.name, status: "queued" };
          case "preparing":
            return { id: row.id, name: row.name, status: "preparing" };
          case "uploading":
            return {
              id: row.id,
              name: row.name,
              status: "uploading",
              progress: state.progress,
            };
          case "finalizing":
            return { id: row.id, name: row.name, status: "finalizing" };
          case "error":
            return { id: row.id, name: row.name, status: "error", error: state.error };
        }
      }),
    );
  }

  function setRowProgress(id: number, progress: number): void {
    if (!aliveRef.current) return;
    setRows((current) =>
      current.map((row): UploadRow =>
        row.id === id && row.status === "uploading" ? { ...row, progress } : row,
      ),
    );
  }

  function removeRow(id: number): void {
    if (!aliveRef.current) return;
    setRows((current) => current.filter((row) => row.id !== id));
  }

  async function runJob(job: UploadJob): Promise<void> {
    const { id, file, kind } = job;
    setRowState(id, { status: "preparing" });

    const controller = new AbortController();
    controllersRef.current.add(controller);
    let capability: UploadCapability;
    try {
      const response = await fetch("/api/admin/media/upload-capability", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          maxBytes: file.size,
          visibility,
          ...(kind === undefined ? {} : { kind }),
          ttl: TTL_SECONDS,
        }),
        signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!response.ok || !isUploadCapability(payload)) {
        const code =
          typeof payload === "object" && payload !== null && "error" in payload
            ? String((payload as { error?: unknown }).error)
            : undefined;
        setRowState(id, { status: "error", error: friendlyError(code, visibility) });
        return;
      }
      capability = payload;
    } catch {
      if (!aliveRef.current) return;
      setRowState(id, { status: "error", error: "The upload capability service is unavailable." });
      return;
    } finally {
      controllersRef.current.delete(controller);
    }

    if (file.size > capability.maxBytes) {
      setRowState(id, {
        status: "error",
        error: "The file is larger than the current upload limit.",
      });
      return;
    }

    setRowState(id, { status: "uploading", progress: 0 });
    let uploader: Upload | null = null;
    try {
      await new Promise<void>((resolve) => {
        uploader = new Upload(file, {
          endpoint: capability.uploadUrl,
          headers: { Authorization: `Upload ${capability.token}` },
          metadata: {
            filename: file.name,
            visibility,
            ...(kind === undefined ? {} : { kind }),
          },
          uploadSize: file.size,
          retryDelays: [0, 1000, 3000, 5000],
          removeFingerprintOnSuccess: true,
          onProgress(bytesSent, bytesTotal) {
            if (!aliveRef.current) return;
            if (bytesTotal > 0) {
              setRowProgress(id, Math.round((bytesSent / bytesTotal) * 100));
            }
          },
          async onSuccess({ lastResponse }) {
            if (!aliveRef.current) {
              resolve();
              return;
            }
            const assetId = lastResponse.getHeader("x-media-asset-id");
            if (!assetId) {
              setRowState(id, {
                status: "error",
                error: "The media service did not return the created asset.",
              });
              resolve();
              return;
            }
            setRowState(id, { status: "finalizing" });
            const finalizeController = new AbortController();
            controllersRef.current.add(finalizeController);
            try {
              const response = await fetch("/api/admin/media/finalize", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ assetId, target: "library", visibility }),
                signal: finalizeController.signal,
              });
              const payload: unknown = await response.json().catch(() => null);
              if (!aliveRef.current) {
                resolve();
                return;
              }
              if (!response.ok) {
                const code =
                  typeof payload === "object" && payload !== null && "error" in payload
                    ? String((payload as { error?: unknown }).error)
                    : undefined;
                setRowState(id, { status: "error", error: friendlyError(code, visibility) });
                if (code === "finalize_timeout") router.refresh();
                resolve();
                return;
              }
              removeRow(id);
              router.refresh();
              resolve();
            } catch {
              if (!aliveRef.current) {
                resolve();
                return;
              }
              setRowState(id, {
                status: "error",
                error: "The upload finished but publishing it failed. Try the upload again.",
              });
              resolve();
            } finally {
              controllersRef.current.delete(finalizeController);
            }
          },
          onError(uploadError) {
            if (!aliveRef.current) {
              resolve();
              return;
            }
            const code = uploadErrorCode(uploadError);
            setRowState(id, { status: "error", error: friendlyError(code, visibility) });
            resolve();
          },
        });
        activeUploadersRef.current.add(uploader);
        uploader.start();
      });
    } finally {
      if (uploader) activeUploadersRef.current.delete(uploader);
    }
  }

  function pump(): void {
    while (
      aliveRef.current &&
      activeCountRef.current < parallelLimit &&
      queueRef.current.length > 0
    ) {
      const job = queueRef.current.shift();
      if (!job) break;
      activeCountRef.current += 1;
      void runJob(job)
        .catch(() => {
          setRowState(job.id, {
            status: "error",
            error: "The upload could not be completed. Try again.",
          });
        })
        .finally(() => {
          activeCountRef.current -= 1;
          pump();
        });
    }
  }

  function enqueue(files: File[]): void {
    const nextRows: UploadRow[] = [];
    for (const file of files) {
      const id = nextIdRef.current;
      nextIdRef.current += 1;
      const classified = validateAndClassify(file);
      if ("error" in classified) {
        nextRows.push({ id, name: file.name, status: "error", error: classified.error });
        continue;
      }
      nextRows.push({ id, name: file.name, status: "queued" });
      queueRef.current.push({ id, file, kind: classified.kind });
    }
    if (nextRows.length === 0) return;
    setRows((current) => [...current, ...nextRows]);
    pump();
  }

  return (
    <div style={{ marginBottom: "1rem" }}>
      <input
        type="file"
        accept={ACCEPT}
        multiple
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) enqueue(files);
        }}
        style={{ fontSize: "0.85rem" }}
      />
      {rows.length > 0 && (
        <ul
          style={{
            listStyle: "none",
            padding: 0,
            margin: "0.4rem 0 0",
            display: "flex",
            flexDirection: "column",
            gap: "0.2rem",
            fontSize: "0.8rem",
          }}
        >
          {rows.map((row) => (
            <li key={row.id} style={{ color: "var(--color-muted)" }}>
              {row.name} ·{" "}
              <span style={{ color: row.status === "error" ? "#c0392b" : undefined }}>
                {rowStatusText(row)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
