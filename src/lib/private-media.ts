import { cache } from "react";
import { mintMediaReadCapability, privateMediaUrl } from "./media-capabilities";
import { MEDIA_READ_TIMEOUT_MS, mediaReferenceNamespace } from "./media-client";
import { LIBRARY_REFERENCE_PREFIX } from "./media-library";
import { logServerFailure } from "./observability";
import { privateReadTtlSeconds } from "./private-media-settings";

/** Build one capability-scoped private file URL for an asset. */
export type PrivateFileUrl = (mediaId: string, file: string) => string;

/** Existing capability grant and URL builder for one rendered media scope. */
export interface PrivateMediaAccess {
  capability: string;
  fileUrl: PrivateFileUrl;
}

async function ttlOrThrow(): Promise<number> {
  const ttlSeconds = await privateReadTtlSeconds();
  if (ttlSeconds === null) {
    throw new Error("private media capability lifetime unavailable");
  }
  return ttlSeconds;
}

/** One asset-scoped grant for the asset detail page; no file claim is set. */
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

/**
 * Build a file-URL builder for one asset using an asset-scoped capability.
 * Failures return null: private media fails closed with no public fallback.
 */
export async function privateAssetAccess(
  mediaId: string,
  sessionToken: string | null,
): Promise<PrivateMediaAccess | null> {
  if (!sessionToken) return null;
  try {
    const capability = await mintAsset(sessionToken, mediaId);
    return {
      capability: capability.token,
      fileUrl: (id, file) => privateMediaUrl(id, file, capability.token),
    };
  } catch (error) {
    logServerFailure("asset capability", error);
    return null;
  }
}

/**
 * Build a file-URL builder covering every library asset with one
 * namespace/prefix capability. Failures return null so the grid fails closed.
 */
export async function privateLibraryAccess(
  sessionToken: string | null,
): Promise<PrivateMediaAccess | null> {
  if (!sessionToken) return null;
  try {
    const capability = await mintLibrary(
      sessionToken,
      mediaReferenceNamespace(),
      LIBRARY_REFERENCE_PREFIX,
    );
    return {
      capability: capability.token,
      fileUrl: (mediaId, file) => privateMediaUrl(mediaId, file, capability.token),
    };
  } catch (error) {
    logServerFailure("library capability", error);
    return null;
  }
}
