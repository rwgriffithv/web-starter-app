"use client";

import { useState } from "react";
import type { AudioDeliveryView } from "@/lib/media-delivery";

export interface MediaAudioProps {
  view: AudioDeliveryView;
  className?: string;
  /** Accessible label for the audio controls. */
  label?: string;
  /** Render processing/failure status text below the media. */
  showStatus?: boolean;
}

interface AudioInteraction {
  signature: string;
  errored: boolean;
}

function statusMessage(
  view: AudioDeliveryView,
  errored: boolean,
  showStatus: boolean,
): string | null {
  if (view.status === "processing") return showStatus ? "Processing audio…" : null;
  if (view.status === "failed") return showStatus ? "Audio processing failed." : null;
  if (errored) return "Audio playback failed.";
  if (view.hasPending) {
    return showStatus ? "Optimizing additional audio formats…" : null;
  }
  return null;
}

export function MediaAudio({
  view,
  className,
  label,
  showStatus = true,
}: MediaAudioProps) {
  const sourceSignature = view.sources
    .map((source) => `${source.variant}:${source.file}:${source.type}`)
    .join("|");
  const [interaction, setInteraction] = useState<AudioInteraction>({
    signature: sourceSignature,
    errored: false,
  });
  const errored = interaction.signature === sourceSignature ? interaction.errored : false;
  const hasSources = view.sources.length > 0;
  const message = statusMessage(view, errored, showStatus);
  const rootClassName = ["media-audio", className]
    .filter((value): value is string => Boolean(value))
    .join(" ");

  return (
    <div className={rootClassName}>
      {hasSources ? (
        <audio
          key={sourceSignature}
          controls
          preload="metadata"
          aria-label={label ?? undefined}
          onError={() => setInteraction({ signature: sourceSignature, errored: true })}
        >
          {view.sources.map((source) => (
            <source
              key={`${source.variant}:${source.file}`}
              src={source.url}
              type={source.type}
            />
          ))}
        </audio>
      ) : null}
      {message ? (
        <p className="media-status" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
