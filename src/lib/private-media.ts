import { cache } from "react";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import type { MediaKind } from "./media-client";
import { MEDIA_READ_TIMEOUT_MS, mediaReferenceNamespace } from "./media-client";
import { LIBRARY_REFERENCE_PREFIX, type LibraryItem } from "./media-library";
import { logServerFailure } from "./observability";
import { privateReadTtlSeconds } from "./private-media-settings";

export interface PrivateMediaUrls {
  url: string;
  posterUrl: string | null;
}

export interface PrivateMediaAsset {
  mediaId: string;
  file: string;
  kind: MediaKind;
}

const POSTER_FILE = "poster.webp";

async function ttlOrThrow(): Promise<number> {
  const ttlSeconds = await privateReadTtlSeconds();
  if (ttlSeconds === null) {
    throw new Error("private media capability lifetime unavailable");
  }
  return ttlSeconds;
}

/** One asset-scoped grant for the asset detail page; no file claim so the poster is covered. */
const mintAsset = cache(async (sessionToken: string, mediaId: string) =>
  mintMediaReadCapability(
    sessionToken,
    { kind: "asset", assetId: mediaId },
    { ttlSeconds: await ttlOrThrow(), timeoutMs: MEDIA_READ_TIMEOUT_MS },
  ),
);

/** One namespace-scoped grant for every item in the library grid. */
const mintLibrary = cache(
  async (sessionToken: string, namespace: string, prefix: string) =>
    mintMediaReadCapability(
      sessionToken,
      { kind: "namespace", namespace, prefix },
      { ttlSeconds: await ttlOrThrow(), timeoutMs: MEDIA_READ_TIMEOUT_MS },
    ),
);

function urlsFor(
  media: PrivateMediaAsset,
  capability: string,
): PrivateMediaUrls {
  return {
    url: privateMediaUrl(media.mediaId, media.file, capability),
    posterUrl:
      media.kind === "video"
        ? privateMediaUrl(media.mediaId, POSTER_FILE, capability)
        : null,
  };
}

export async function privateAssetUrls(
  media: PrivateMediaAsset | null,
  sessionToken: string | null,
): Promise<PrivateMediaUrls | null> {
  if (!media || !sessionToken) return null;
  try {
    const capability = await mintAsset(sessionToken, media.mediaId);
    return urlsFor(media, capability.token);
  } catch (error) {
    logServerFailure("asset capability", error);
    return null;
  }
}

/**
 * Build a map of asset-id -> URLs using one namespace/prefix capability. A
 * listing or mint failure yields an empty map: the grid fails closed rather
 * than falling back to public URLs.
 */
export async function privateLibraryUrls(
  items: LibraryItem[],
  sessionToken: string | null,
): Promise<Map<string, PrivateMediaUrls>> {
  const urls = new Map<string, PrivateMediaUrls>();
  if (items.length === 0 || !sessionToken) return urls;
  let capability: string;
  try {
    capability = (
      await mintLibrary(sessionToken, mediaReferenceNamespace(), LIBRARY_REFERENCE_PREFIX)
    ).token;
  } catch (error) {
    logServerFailure("library capability", error);
    return urls;
  }
  for (const item of items) {
    try {
      urls.set(item.mediaId, urlsFor(item, capability));
    } catch (error) {
      logServerFailure("library item URL", error);
    }
  }
  return urls;
}
