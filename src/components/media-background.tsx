import type { BackgroundDeliveryView } from "@/lib/media-delivery";
import { LiveBackgroundVideo, type BackgroundPollTarget } from "./live-background-video";
import { MediaPicture } from "./media-picture";
import { MediaVideo } from "./media-video";

interface MediaBackgroundProps {
  view: BackgroundDeliveryView;
  variant?: "page" | "preview";
  /** Existing capability scope for status-only polling of pending videos. */
  poll?: BackgroundPollTarget | undefined;
}

export function MediaBackground({ view, variant = "page", poll }: MediaBackgroundProps) {
  const className = variant === "page" ? "media-background" : "media-background-preview";
  const showStatus = variant === "preview";
  const statusClassName = showStatus ? "media-background-preview-status" : undefined;
  return (
    <div className={className} aria-hidden="true">
      {view.kind === "image" ? (
        view.picture ? (
          <MediaPicture
            picture={view.picture}
            alt=""
            loading="eager"
            decoding="async"
            className="media-background-picture"
          />
        ) : null
      ) : view.hasPending && poll ? (
        <LiveBackgroundVideo
          view={view}
          poll={poll}
          showStatus={showStatus}
          statusClassName={statusClassName}
        />
      ) : (
        <MediaVideo
          view={view}
          variant="background"
          className="media-background-video"
          showStatus={showStatus}
          statusClassName={statusClassName}
        />
      )}
      <div className="media-background-overlay" />
    </div>
  );
}
