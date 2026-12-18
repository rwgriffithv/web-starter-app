import {
  deleteMediaReference,
  getMediaManifests,
  getMediaReference,
  listMediaReferences,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  type MediaManifest,
} from "./media-client";
import { MEDIA_ID_PATTERN } from "./media-manifest";
import { logServerFailure } from "./observability";

/** The demo library is one app-owned namespace plus a key prefix. */
export const LIBRARY_REFERENCE_PREFIX = "library:";

const LIBRARY_PAGE_SIZE = 200;

/**
 * The app-owned reference payload is always an empty object; display and
 * delivery facts come from the asset manifest. Items keep only stable asset
 * metadata plus the reference key.
 */
export interface LibraryItem {
  key: string;
  mediaId: string;
  originalName: string;
  ext: string;
  width: number | null;
  height: number | null;
  createdAt: string;
}

export function libraryReferenceKey(assetId: string): string {
  if (!MEDIA_ID_PATTERN.test(assetId)) {
    throw new Error("invalid media asset id");
  }
  return `${LIBRARY_REFERENCE_PREFIX}${assetId}`;
}

/**
 * List the demo library through the management API. References whose asset
 * id does not match are skipped and logged rather than rendering a broken
 * grid; the namespace capability still bounds the actual private reads.
 */
export async function listLibraryItems(): Promise<LibraryItem[]> {
  const namespace = mediaReferenceNamespace();
  const items: LibraryItem[] = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const page = await listMediaReferences(namespace, LIBRARY_REFERENCE_PREFIX, {
      limit: LIBRARY_PAGE_SIZE,
      offset,
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    total = page.total;
    if (page.items.length === 0) break;
    for (const entry of page.items) {
      if (entry.ref.assetId !== entry.asset.id) {
        logServerFailure(
          "library reference read",
          new Error(`asset mismatch for "${entry.ref.key}"`),
        );
        continue;
      }
      items.push({
        key: entry.ref.key,
        mediaId: entry.asset.id,
        originalName: entry.asset.originalName,
        ext: entry.asset.ext,
        width: entry.asset.width,
        height: entry.asset.height,
        createdAt: entry.asset.createdAt,
      });
    }
    offset += page.items.length;
  }
  return items;
}

async function libraryReferenceAbsent(namespace: string, key: string): Promise<boolean> {
  try {
    await getMediaReference(namespace, key, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    return false;
  } catch (error) {
    return error instanceof MediaServiceError && error.status === 404;
  }
}

/**
 * Remove one library item by deleting only its `library:<assetId>` reference.
 * The asset becomes unreferenced and follows the media service's retention
 * policy; other references to the same asset are untouched. A timeout is not
 * proof that the delete failed, so reconcile with a bounded read and report
 * success only when the reference is confirmed absent.
 */
export async function deleteLibraryItem(mediaId: string): Promise<void> {
  const key = libraryReferenceKey(mediaId);
  const namespace = mediaReferenceNamespace();
  try {
    await deleteMediaReference(namespace, key);
  } catch (error) {
    if (
      error instanceof MediaServiceError &&
      error.timedOut &&
      (await libraryReferenceAbsent(namespace, key))
    ) {
      return;
    }
    throw error;
  }
}

/**
 * Fetch plan-derived manifests for the library in bounded batches. Missing
 * assets are omitted by the service; failures log and yield an empty map so
 * pages fail closed without blocking the rest of the admin shell.
 */
export async function getLibraryManifests(
  items: LibraryItem[],
): Promise<Map<string, MediaManifest>> {
  if (items.length === 0) return new Map();
  try {
    const manifests = await getMediaManifests(
      items.map((item) => item.mediaId),
      { timeoutMs: MEDIA_READ_TIMEOUT_MS },
    );
    return new Map(manifests.map((manifest) => [manifest.assetId, manifest]));
  } catch (error) {
    logServerFailure("library manifest read", error);
    return new Map();
  }
}
