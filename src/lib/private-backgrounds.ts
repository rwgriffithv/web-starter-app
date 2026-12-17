import { cache } from "react";
import { ADMIN_BACKGROUND_KEY, backgroundDeliveryView, type BackgroundMedia } from "./backgrounds";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import {
  getMediaManifest,
  MEDIA_READ_TIMEOUT_MS,
  mediaReferenceNamespace,
  type MediaManifest,
} from "./media-client";
import type { BackgroundDeliveryView, MediaUrlScope } from "./media-delivery";
import { logServerFailure } from "./observability";
import { privateReadTtlSeconds } from "./private-media-settings";

/** Admin background view plus the existing capability scope used to poll it. */
export interface PrivateBackgroundDelivery {
  mediaId: string;
  view: BackgroundDeliveryView;
  urlScope: MediaUrlScope;
}

/**
 * Request-scoped mint for the admin background reference. The layout and the
 * media page both render this background, so they share one capability.
 */
const mintAdminBackground = cache(
  async (sessionToken: string, _mediaId: string) => {
    const ttlSeconds = await privateReadTtlSeconds();
    if (ttlSeconds === null) {
      throw new Error("private media capability lifetime unavailable");
    }
    return mintMediaReadCapability(
      sessionToken,
      {
        kind: "reference",
        namespace: mediaReferenceNamespace(),
        key: ADMIN_BACKGROUND_KEY,
      },
      { ttlSeconds, timeoutMs: MEDIA_READ_TIMEOUT_MS },
    );
  },
);

const manifestForAsset = cache(async (mediaId: string): Promise<MediaManifest> =>
  getMediaManifest(mediaId, { timeoutMs: MEDIA_READ_TIMEOUT_MS }),
);

/**
 * Build the admin background delivery view with one reference-scoped
 * capability covering every derivative file. A missing session, manifest,
 * settings failure, or mint failure removes the background; there is no
 * unsigned or public fallback for private media.
 */
export async function privateBackgroundView(
  background: BackgroundMedia | null,
  sessionToken: string | null,
): Promise<PrivateBackgroundDelivery | null> {
  if (!background || !sessionToken) return null;
  try {
    const [capability, manifest] = await Promise.all([
      mintAdminBackground(sessionToken, background.mediaId),
      manifestForAsset(background.mediaId),
    ]);
    if (manifest.kind !== "image" && manifest.kind !== "video") {
      logServerFailure(
        "admin background capability",
        new Error(`unsupported background kind "${manifest.kind}"`),
      );
      return null;
    }
    const view = backgroundDeliveryView(manifest, (file) =>
      privateMediaUrl(background.mediaId, file, capability.token),
    );
    if (!view) {
      logServerFailure(
        "admin background capability",
        new Error("background manifest has no deliveryable image/video view"),
      );
      return null;
    }
    return {
      mediaId: background.mediaId,
      view,
      urlScope: { visibility: "private", capability: capability.token },
    };
  } catch (error) {
    logServerFailure("admin background capability", error);
    return null;
  }
}
