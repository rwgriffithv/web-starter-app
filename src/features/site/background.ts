import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type BackgroundDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import type { MediaManifest } from "@/lib/media-manifest";

export interface BackgroundMediaView {
  mediaId: string;
  view: BackgroundDeliveryView;
  scope: MediaUrlScope;
}

/**
 * Map a background manifest into an image/video delivery view for the given
 * URL scope. Non-image/video or undeliverable manifests return null.
 */
export function buildBackgroundView(
  manifest: MediaManifest,
  mediaId: string,
  scope: MediaUrlScope,
): BackgroundDeliveryView | null {
  const view = buildMediaDelivery(manifest, {
    fileUrl: mediaFileUrlBuilder(scope, mediaId),
    sizes: "100vw",
    alt: "",
    loading: "eager",
    decoding: "async",
  });
  if (view.kind === "image") {
    return view.picture ? view : null;
  }
  if (view.kind === "video") return view;
  return null;
}
