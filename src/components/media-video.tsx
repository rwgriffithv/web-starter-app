"use client";

import { useState, useSyncExternalStore } from "react";
import type { VideoDeliveryView } from "@/lib/media-delivery";
import { MediaPicture } from "./media-picture";

export interface MediaVideoProps {
  view: VideoDeliveryView;
  variant?: "background" | "player";
  className?: string;
  /** Accessible label for player controls. */
  label?: string;
  /** Render processing/failure status text below the media. */
  showStatus?: boolean | undefined;
  /** Parent-owned styling hook applied to the status slot. */
  statusClassName?: string | undefined;
}

const subscribeNoop = () => () => {};

interface VideoInteraction {
  signature: string;
  posterDismissed: boolean;
  errored: boolean;
}

function statusMessage(
  view: VideoDeliveryView,
  errored: boolean,
  showStatus: boolean,
  isBackground: boolean,
): string | null {
  if (view.status === "processing") return showStatus ? "Processing video…" : null;
  if (view.status === "failed") return showStatus ? "Video processing failed." : null;
  if (errored) return isBackground && !showStatus ? null : "Video playback failed.";
  if (view.hasPending) {
    return showStatus ? "Optimizing additional video formats…" : null;
  }
  return null;
}

export function MediaVideo({
  view,
  variant = "player",
  className,
  label,
  showStatus = true,
  statusClassName,
}: MediaVideoProps) {
  const hydrated = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const sourceSignature = view.sources
    .map((source) => `${source.variant}:${source.file}:${source.type}`)
    .join("|");
  const [interaction, setInteraction] = useState<VideoInteraction>({
    signature: sourceSignature,
    posterDismissed: false,
    errored: false,
  });
  const interactionCurrent = interaction.signature === sourceSignature;
  const posterDismissed = interactionCurrent ? interaction.posterDismissed : false;
  const errored = interactionCurrent ? interaction.errored : false;
  const hasSources = view.sources.length > 0;
  const isBackground = variant === "background";

  function updateInteraction(patch: Partial<Pick<VideoInteraction, "posterDismissed" | "errored">>): void {
    setInteraction({ signature: sourceSignature, posterDismissed, errored, ...patch });
  }

  const overlayVisible =
    view.poster !== null &&
    (errored || (hydrated && hasSources && !posterDismissed));
  const message = statusMessage(view, errored, showStatus, isBackground);
  const rootClassName = [
    "media-video",
    isBackground ? "media-video-background" : "media-video-player",
    className,
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ");
  const statusClass = ["media-status", statusClassName]
    .filter((value): value is string => Boolean(value))
    .join(" ");

  return (
    <div className={rootClassName}>
      {hasSources ? (
        <video
          key={sourceSignature}
          controls={!isBackground}
          autoPlay={isBackground}
          muted={isBackground}
          loop={isBackground}
          playsInline
          preload={isBackground ? "auto" : "metadata"}
          poster={view.posterJpegUrl ?? undefined}
          width={view.width ?? undefined}
          height={view.height ?? undefined}
          aria-hidden={isBackground ? true : undefined}
          aria-label={!isBackground && label ? label : undefined}
          onPlay={() => updateInteraction({ posterDismissed: true })}
          onFocus={() => updateInteraction({ posterDismissed: true })}
          onPointerDown={() => updateInteraction({ posterDismissed: true })}
          onError={() => updateInteraction({ errored: true, posterDismissed: false })}
        >
          {view.sources.map((source) => (
            <source
              key={`${source.variant}:${source.file}`}
              src={source.url}
              type={source.type}
            />
          ))}
        </video>
      ) : null}

      {view.poster && (hasSources ? (
        <div
          className="media-video-poster"
          data-hydrated={hydrated ? "true" : "false"}
          data-visible={overlayVisible ? "true" : "false"}
          aria-hidden="true"
        >
          <MediaPicture
            picture={view.poster}
            alt=""
            loading="eager"
            decoding="async"
          />
        </div>
      ) : (
        <div
          className="media-video-poster media-video-poster-static"
          data-hydrated="true"
          data-visible="true"
          aria-hidden="true"
        >
          <MediaPicture
            picture={view.poster}
            alt=""
            loading="eager"
            decoding="async"
          />
        </div>
      ))}

      {message ? (
        <p className={statusClass} role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
