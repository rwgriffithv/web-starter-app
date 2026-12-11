"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Upload } from "tus-js-client";

const ACCEPT = "image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm";
const TTL_SECONDS = 900;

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

function friendlyError(code: string | undefined): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "rate_limited":
      return "Too many uploads. Try again in a minute.";
    case "invalid_request_body":
      return "That file is not supported by the upload policy.";
    case "asset_already_referenced":
      return "That asset is already published by another reference.";
    default:
      return "The upload could not be completed. Try again.";
  }
}

export function LibraryUploader() {
  const [state, setState] = useState<UploadState>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function upload(file: File): Promise<void> {
    if (file.type === "image/gif") {
      setState("error");
      setError("GIF is not supported. Use PNG, JPEG, WebP, AVIF, MP4, or WebM.");
      return;
    }
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      setState("error");
      setError("Only images and videos can be added to the library.");
      return;
    }

    setState("preparing");
    setProgress(0);
    setError(null);
    const kind = file.type.startsWith("video/") ? "video" : "image";

    let capability: UploadCapability;
    try {
      const response = await fetch("/api/admin/media/upload-capability", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          maxBytes: file.size,
          visibility: "private",
          kind,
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
      metadata: { filename: file.name, visibility: "private", kind },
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
        setState("error");
        setError(
          uploadError.message.includes("upload_too_large")
            ? "The file is larger than the current upload limit."
            : "The upload failed. Check your connection and try again.",
        );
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
