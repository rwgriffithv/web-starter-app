"use client";

import { useState } from "react";
import { MediaAudio } from "@/components/media-audio";
import { MediaVideo } from "@/components/media-video";
import { useMediaDerivativePoll } from "@/components/use-media-derivative-poll";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type AudioDeliveryView,
  type MediaUrlScope,
  type VideoDeliveryView,
} from "@/lib/media-delivery";
import type { MediaManifest } from "@/lib/media-manifest";
import { DerivativeDetails } from "./derivative-details";

interface LiveMediaAssetProps {
  initialManifest: MediaManifest;
  initialView: VideoDeliveryView | AudioDeliveryView;
  /** Existing asset-scoped capability; polling never mints a replacement. */
  urlScope: MediaUrlScope;
  sizes: string;
}

interface LiveMediaAssetState {
  manifest: MediaManifest;
  view: VideoDeliveryView | AudioDeliveryView;
}

/**
 * Pending video/audio detail player. It polls status-only manifests and
 * rebuilds delivery views with the page's existing capability URL scope.
 */
export function LiveMediaAsset({
  initialManifest,
  initialView,
  urlScope,
  sizes,
}: LiveMediaAssetProps) {
  const [state, setState] = useState<LiveMediaAssetState>({
    manifest: initialManifest,
    view: initialView,
  });

  useMediaDerivativePoll({
    pending: state.view.hasPending,
    assetIds: state.view.hasPending ? [state.manifest.assetId] : [],
    source: "admin",
    onManifests: (manifests) => {
      setState((current) => {
        if (!current.view.hasPending) return current;
        const manifest = manifests.find(
          (item) => item.assetId === current.manifest.assetId,
        );
        if (!manifest) return current;
        const nextView = buildMediaDelivery(manifest, {
          fileUrl: mediaFileUrlBuilder(urlScope, manifest.assetId),
          sizes,
          alt: manifest.originalName,
          loading: "eager",
        });
        if (current.view.kind === "video" && nextView.kind === "video") {
          return { manifest, view: nextView };
        }
        if (current.view.kind === "audio" && nextView.kind === "audio") {
          return { manifest, view: nextView };
        }
        return current;
      });
    },
  });

  return (
    <>
      {state.view.kind === "video" ? (
        <MediaVideo
          view={state.view}
          variant="player"
          label={state.manifest.originalName}
          className="media-detail-video"
        />
      ) : (
        <MediaAudio
          view={state.view}
          label={state.manifest.originalName}
          className="media-detail-audio"
        />
      )}
      <DerivativeDetails manifest={state.manifest} view={state.view} />
    </>
  );
}
