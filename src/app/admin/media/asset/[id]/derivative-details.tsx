import type { MediaManifest } from "@/lib/media-manifest";
import type { MediaDeliveryView } from "@/lib/media-delivery";

export function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return "—";
  return `${(durationMs / 1000).toFixed(1)} s`;
}

export function formatSize(size: number | null): string {
  if (size === null) return "not materialized";
  return `${size} bytes`;
}

interface DerivativeDetailsProps {
  manifest: MediaManifest;
  view: MediaDeliveryView | null;
}

export function DerivativeDetails({
  manifest,
  view,
}: DerivativeDetailsProps) {
  if (!view) return null;
  if (view.kind === "image" && manifest.image) {
    return (
      <div style={{ marginTop: "1.5rem", fontSize: "0.85rem" }}>
        <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.4rem" }}>
          Image plan
        </h3>
        <ul>
          {manifest.image.formats.map((format) => (
            <li key={format.format}>
              {format.format} ({format.mime}):{" "}
              {format.files
                .map((file) => `${file.width}×${file.height} ${formatSize(file.size)}`)
                .join(", ")}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (view.kind === "video") {
    return (
      <div style={{ marginTop: "1.5rem", fontSize: "0.85rem" }}>
        <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.4rem" }}>
          Video derivatives
        </h3>
        <ul>
          {view.entries.map((entry) => (
            <li key={entry.variant}>
              {entry.variant} ({entry.mime}) · {entry.status} ·{" "}
              {entry.width !== null && entry.height !== null
                ? `${entry.width}×${entry.height}`
                : "dimensions pending"}{" "}
              · {formatDuration(entry.durationMs)} · {formatSize(entry.size)}
              {entry.audioCodec ? ` · audio ${entry.audioCodec}` : " · no audio"}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (view.kind === "audio") {
    return (
      <div style={{ marginTop: "1.5rem", fontSize: "0.85rem" }}>
        <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.4rem" }}>
          Audio derivatives
        </h3>
        <ul>
          {view.entries.map((entry) => (
            <li key={entry.variant}>
              {entry.variant} ({entry.mime}) · {entry.status} ·{" "}
              {formatDuration(entry.durationMs)} · {formatSize(entry.size)}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return null;
}
