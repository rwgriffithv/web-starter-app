import type { BackgroundKind } from "@/lib/backgrounds";

interface MediaBackgroundProps {
  url: string;
  kind: BackgroundKind;
  posterUrl?: string | null;
  variant?: "page" | "preview";
}

export function MediaBackground({
  url,
  kind,
  posterUrl,
  variant = "page",
}: MediaBackgroundProps) {
  const className = variant === "page" ? "media-background" : "media-background-preview";
  return (
    <div
      className={className}
      aria-hidden="true"
      style={kind === "image" ? { backgroundImage: `url(${url})` } : undefined}
    >
      {kind === "video" && (
        <video
          src={url}
          poster={posterUrl ?? undefined}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
        />
      )}
      <div className="media-background-overlay" />
    </div>
  );
}
