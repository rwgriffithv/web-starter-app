"use client";

import { useState } from "react";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type MediaUrlScope,
  type VideoDeliveryView,
} from "@/lib/media-delivery";
import { MediaVideo } from "./media-video";
import { useMediaDerivativePoll } from "./use-media-derivative-poll";

export interface BackgroundPollTarget {
  mediaId: string;
  urlScope: MediaUrlScope;
}

interface LiveBackgroundVideoProps {
  view: VideoDeliveryView;
  poll: BackgroundPollTarget;
  showStatus?: boolean | undefined;
  statusClassName?: string | undefined;
}

/**
 * Pending background video. Status-only polling rebuilds the ready-source set
 * with the background's existing capability URL scope, so unchanged poster and
 * media URLs are never re-minted.
 */
export function LiveBackgroundVideo({
  view: initialView,
  poll,
  showStatus,
  statusClassName,
}: LiveBackgroundVideoProps) {
  const [polled, setPolled] = useState(() => ({ base: initialView, view: initialView }));
  // A new server-rendered prop replaces local polled updates without an effect.
  const view = polled.base === initialView ? polled.view : initialView;

  useMediaDerivativePoll({
    pending: view.hasPending,
    assetIds: view.hasPending ? [poll.mediaId] : [],
    source: poll.urlScope.visibility === "public" ? "home-background" : "admin",
    onManifests: (manifests) => {
      setPolled((current) => {
        const currentView = current.base === initialView ? current.view : initialView;
        if (!currentView.hasPending) return current;
        const manifest = manifests.find((item) => item.assetId === poll.mediaId);
        if (!manifest || manifest.kind !== "video") return current;
        const nextView = buildMediaDelivery(manifest, {
          fileUrl: mediaFileUrlBuilder(poll.urlScope, manifest.assetId),
          sizes: "100vw",
          alt: "",
          loading: "eager",
          decoding: "async",
        });
        return nextView.kind === "video"
          ? { base: initialView, view: nextView }
          : current;
      });
    },
  });

  return (
    <MediaVideo
      view={view}
      variant="background"
      className="media-background-video"
      showStatus={showStatus}
      statusClassName={statusClassName}
    />
  );
}
