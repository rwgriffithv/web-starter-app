"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

interface BackgroundUploaderProps {
  target: "home" | "admin";
  accept: string;
}

type UploadState = "idle" | "uploading" | "error";

export function BackgroundUploader({ target, accept }: BackgroundUploaderProps) {
  const [state, setState] = useState<UploadState>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  function upload(file: File): void {
    if (file.type === "image/gif") {
      setState("error");
      setError("GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.");
      return;
    }
    if (file.type === "image/svg+xml") {
      setState("error");
      setError("SVG is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.");
      return;
    }
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      setState("error");
      setError("Only images and videos are allowed.");
      return;
    }

    setState("uploading");
    setProgress(0);
    setError(null);

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/admin/media/upload?target=${target}&filename=${encodeURIComponent(file.name)}`,
    );
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        setState("idle");
        setProgress(0);
        if (inputRef.current) inputRef.current.value = "";
        router.refresh();
        return;
      }
      setState("error");
      try {
        const body = JSON.parse(xhr.responseText) as { error?: string };
        setError(body.error ?? `Upload failed (${xhr.status})`);
      } catch {
        setError(`Upload failed (${xhr.status})`);
      }
    };
    xhr.onerror = () => {
      setState("error");
      setError("Network error while uploading.");
    };
    xhr.send(file);
  }

  return (
    <div style={{ marginBottom: "1rem" }}>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        disabled={state === "uploading"}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) upload(file);
        }}
        style={{ fontSize: "0.85rem" }}
      />
      {state === "uploading" && (
        <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginTop: "0.4rem" }}>
          Uploading… {progress}%
        </p>
      )}
      {state === "error" && (
        <p style={{ fontSize: "0.8rem", color: "#c0392b", marginTop: "0.4rem" }}>{error}</p>
      )}
    </div>
  );
}
