import {
  deleteMediaReference,
  getMediaManifest,
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  publicMediaUrl,
  putMediaReference,
  type MediaManifest,
} from "./media-client";
import {
  buildMediaDelivery,
  type BackgroundDeliveryView,
} from "./media-delivery";
import { MEDIA_ID_PATTERN } from "./media-manifest";
import { logServerFailure } from "./observability";

export type BackgroundKind = "image" | "video";

// Backgrounds are an app concept. The media service stores a reference with
// an opaque payload; all display facts come from the asset manifest.
export interface BackgroundMedia {
  mediaId: string;
}

export const HOME_BACKGROUND_KEY = "home_background";
export const ADMIN_BACKGROUND_KEY = "admin_background";

export async function getBackground(key: string): Promise<BackgroundMedia | null> {
  try {
    const { ref } = await getMediaReference(mediaReferenceNamespace(), key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    if (!MEDIA_ID_PATTERN.test(ref.assetId)) {
      logServerFailure("background reference", new Error(`invalid asset id for "${key}"`));
      return null;
    }
    return { mediaId: ref.assetId };
  } catch (error) {
    // A missing reference or unavailable service means "no background": pages
    // must still render. A 404 is the normal empty state; keep one diagnostic
    // signal for real failures.
    if (!(error instanceof MediaServiceError && error.status === 404)) {
      logServerFailure("background read", error);
    }
    return null;
  }
}

export async function getBackgroundManifest(
  background: BackgroundMedia | null,
): Promise<MediaManifest | null> {
  if (!background) return null;
  try {
    const manifest = await getMediaManifest(background.mediaId, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    if (manifest.kind !== "image" && manifest.kind !== "video") {
      logServerFailure(
        "background manifest",
        new Error(`unsupported background kind "${manifest.kind}"`),
      );
      return null;
    }
    return manifest;
  } catch (error) {
    logServerFailure("background manifest", error);
    return null;
  }
}

/**
 * Status-only read for the currently published public home background. The
 * polling route accepts an asset id because the rendered page already knows
 * which background it displays; a replaced or private background returns null.
 */
export async function getHomeBackgroundStatus(assetId: string): Promise<MediaManifest | null> {
  try {
    const { ref, asset } = await getMediaReference(
      mediaReferenceNamespace(),
      HOME_BACKGROUND_KEY,
      { timeoutMs: MEDIA_READ_TIMEOUT_MS },
    );
    if (
      ref.assetId !== assetId ||
      !asset.referenced ||
      asset.visibility !== "public"
    ) {
      return null;
    }
    const manifest = await getMediaManifest(assetId, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    return manifest.kind === "video" ? manifest : null;
  } catch (error) {
    if (!(error instanceof MediaServiceError && error.status === 404)) {
      logServerFailure("home background status", error);
    }
    return null;
  }
}

/** Map a background manifest into the image/video delivery view. */
export function backgroundDeliveryView(
  manifest: MediaManifest | null,
  fileUrl: (file: string) => string,
): BackgroundDeliveryView | null {
  if (!manifest) return null;
  const view = buildMediaDelivery(manifest, {
    fileUrl,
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

export function publicBackgroundView(
  manifest: MediaManifest | null,
  mediaId: string,
): BackgroundDeliveryView | null {
  return backgroundDeliveryView(manifest, (file) => publicMediaUrl(mediaId, file));
}

async function referenceMatches(
  namespace: string,
  key: string,
  mediaId: string,
): Promise<boolean> {
  try {
    const { ref } = await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    return ref.assetId === mediaId;
  } catch {
    // A read that also fails cannot confirm the write.
    return false;
  }
}

async function referenceAbsent(namespace: string, key: string): Promise<boolean> {
  try {
    await getMediaReference(namespace, key, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    return false;
  } catch (error) {
    return error instanceof MediaServiceError && error.status === 404;
  }
}

// Setting a background replaces the reference atomically. The payload is an
// empty object; the manifest owns kind, formats, and poster selection. Setting
// null removes the reference; the media service unreferences the asset and
// retention takes over.
//
// A timeout is not proof that the write failed. Both branches reconcile with a
// short read so a committed write whose response was lost is reported as
// success instead of prompting a retry.
export async function setBackground(key: string, mediaId: string | null): Promise<void> {
  const namespace = mediaReferenceNamespace();
  if (mediaId === null) {
    try {
      await deleteMediaReference(namespace, key);
    } catch (error) {
      if (
        error instanceof MediaServiceError &&
        error.timedOut &&
        (await referenceAbsent(namespace, key))
      ) {
        return;
      }
      throw error;
    }
    return;
  }

  try {
    // Target writes explicitly clear tags so tags on a previous background
    // key are never inherited when the reference is repointed.
    await putMediaReference(namespace, key, mediaId, {}, []);
  } catch (error) {
    if (
      error instanceof MediaServiceError &&
      error.timedOut &&
      (await referenceMatches(namespace, key, mediaId))
    ) {
      return;
    }
    throw error;
  }
}
