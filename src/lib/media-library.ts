import {
  createMediaTag,
  deleteMediaReference,
  deleteMediaTag,
  getMediaManifests,
  getMediaReference,
  getMediaTag,
  listMediaReferences,
  listMediaTags,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  renameMediaTag,
  replaceMediaReferenceTags,
  type MediaManifest,
  type MediaReferenceResponse,
  type MediaReferenceTag,
  type MediaTag,
  type MediaTagList,
} from "./media-client";
import {
  MEDIA_LIBRARY_PAGE_SIZE,
  MEDIA_TAG_ID_PATTERN,
  MEDIA_TAG_PAGE_MAX,
  MEDIA_TAG_PAGE_SIZE,
} from "./media-admin-types";
import {
  MEDIA_ID_PATTERN,
  type MediaKind,
  type MediaVisibility,
} from "./media-manifest";
import { logServerFailure } from "./observability";

/** The demo library is one app-owned namespace plus a key prefix. */
export const LIBRARY_REFERENCE_PREFIX = "library:";

export const LIBRARY_PAGE_SIZE = MEDIA_LIBRARY_PAGE_SIZE;
const MAX_LIBRARY_PAGE_SIZE = 50;
const MAX_MEDIA_OFFSET = 2_147_483_647;

/**
 * The app-owned reference payload is always an empty object; display and
 * delivery facts come from the asset and the reference tag memberships.
 */
export interface LibraryItem {
  key: string;
  mediaId: string;
  originalName: string;
  ext: string;
  mime: string;
  kind: MediaKind;
  visibility: MediaVisibility;
  tags: MediaReferenceTag[];
  width: number | null;
  height: number | null;
  createdAt: string;
}

export interface LibraryPageOptions {
  visibility: MediaVisibility;
  q?: string;
  tag?: string;
  kinds?: MediaKind[];
  limit?: number;
  offset?: number;
}

export interface LibraryPage {
  items: LibraryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface LibraryTagQuery {
  q?: string;
  limit?: number;
  offset?: number;
}

export function libraryReferenceKey(assetId: string): string {
  if (!MEDIA_ID_PATTERN.test(assetId)) {
    throw new Error("invalid media asset id");
  }
  return `${LIBRARY_REFERENCE_PREFIX}${assetId}`;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isInteger(limit) || limit < 1) {
    return LIBRARY_PAGE_SIZE;
  }
  return Math.min(limit, MAX_LIBRARY_PAGE_SIZE);
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined || !Number.isInteger(offset) || offset < 0) return 0;
  return Math.min(offset, MAX_MEDIA_OFFSET);
}

function toLibraryItem(entry: MediaReferenceResponse): LibraryItem | null {
  if (entry.ref.assetId !== entry.asset.id) {
    logServerFailure(
      "library reference read",
      new Error(`asset mismatch for "${entry.ref.key}"`),
    );
    return null;
  }
  return {
    key: entry.ref.key,
    mediaId: entry.asset.id,
    originalName: entry.asset.originalName,
    ext: entry.asset.ext,
    mime: entry.asset.mime,
    kind: entry.asset.kind,
    visibility: entry.asset.visibility,
    tags: entry.ref.tags,
    width: entry.asset.width,
    height: entry.asset.height,
    createdAt: entry.asset.createdAt,
  };
}

/**
 * List one bounded, visibility-scoped page of the demo library through the
 * management API. References whose ref/asset ids disagree or whose visibility
 * does not match the requested view are skipped and logged rather than
 * rendering a broken or cross-tab grid; the capability still bounds reads.
 */
export async function listLibraryPage(
  options: LibraryPageOptions,
): Promise<LibraryPage> {
  const namespace = mediaReferenceNamespace();
  const limit = clampLimit(options.limit);
  const offset = clampOffset(options.offset);
  const page = await listMediaReferences(namespace, LIBRARY_REFERENCE_PREFIX, {
    visibility: options.visibility,
    limit,
    offset,
    timeoutMs: MEDIA_READ_TIMEOUT_MS,
    ...(options.q === undefined || options.q === "" ? {} : { q: options.q }),
    ...(options.tag === undefined || options.tag === "" ? {} : { tag: options.tag }),
    ...(options.kinds === undefined || options.kinds.length === 0
      ? {}
      : { kinds: options.kinds }),
  });
  const items: LibraryItem[] = [];
  for (const entry of page.items) {
    const item = toLibraryItem(entry);
    if (!item) continue;
    if (item.visibility !== options.visibility) {
      logServerFailure(
        "library reference read",
        new Error(`visibility mismatch for "${entry.ref.key}"`),
      );
      continue;
    }
    items.push(item);
  }
  return {
    items,
    total: page.total,
    limit: page.limit,
    offset: page.offset,
  };
}

/**
 * Bounded tag selector/list read scoped to the app namespace. Used by the
 * picker and library tag controls (searchable, paginated; never loop-all).
 */
export async function listLibraryTags(
  query: LibraryTagQuery = {},
): Promise<MediaTagList> {
  const namespace = mediaReferenceNamespace();
  const limit =
    query.limit === undefined || !Number.isInteger(query.limit) || query.limit < 1
      ? MEDIA_TAG_PAGE_SIZE
      : Math.min(query.limit, MEDIA_TAG_PAGE_MAX);
  const offset = clampOffset(query.offset);
  return listMediaTags(namespace, {
    limit,
    offset,
    timeoutMs: MEDIA_READ_TIMEOUT_MS,
    ...(query.q === undefined || query.q === "" ? {} : { q: query.q }),
  });
}

/**
 * Read one app-namespace tag by id; 404/malformed ids and tags owned by another
 * namespace yield null. Tag routes are id-keyed on the service, so the app
 * wrapper enforces namespace ownership before exposing or mutating a tag.
 */
export async function getLibraryTag(tagId: string): Promise<MediaTag | null> {
  if (!MEDIA_TAG_ID_PATTERN.test(tagId)) return null;
  try {
    const tag = await getMediaTag(tagId, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    return tag.namespace === mediaReferenceNamespace() ? tag : null;
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) return null;
    throw error;
  }
}

function tagNotFoundError(): MediaServiceError {
  return new MediaServiceError(404, JSON.stringify({ error: "tag_not_found" }));
}

export function createLibraryTag(name: string): Promise<MediaTag> {
  return createMediaTag(mediaReferenceNamespace(), name);
}

export async function renameLibraryTag(tagId: string, name: string): Promise<MediaTag> {
  if ((await getLibraryTag(tagId)) === null) throw tagNotFoundError();
  return renameMediaTag(tagId, name);
}

export async function deleteLibraryTag(tagId: string): Promise<void> {
  // A tag missing from this namespace is idempotently deleted (no-op), and a
  // foreign-namespace tag is never sent to the id-keyed service mutation.
  if ((await getLibraryTag(tagId)) === null) return;
  try {
    await deleteMediaTag(tagId);
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut) {
      try {
        await getMediaTag(tagId, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
      } catch (readError) {
        if (readError instanceof MediaServiceError && readError.status === 404) {
          return;
        }
      }
    }
    throw error;
  }
}

function sameTagIdSet(current: readonly MediaReferenceTag[], desired: readonly string[]): boolean {
  if (current.length !== desired.length) return false;
  const currentIds = new Set(current.map((tag) => tag.id));
  return desired.every((id) => currentIds.has(id));
}

/**
 * Replace one library reference's complete tag set. A timeout is not proof
 * that the write failed, so reconcile with a bounded reference read and report
 * the reconciled response only when the stored tag set matches the request.
 */
export async function replaceLibraryItemTags(
  mediaId: string,
  tagIds: string[],
): Promise<MediaReferenceResponse> {
  const key = libraryReferenceKey(mediaId);
  const namespace = mediaReferenceNamespace();
  try {
    return await replaceMediaReferenceTags(namespace, key, tagIds);
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut) {
      try {
        const current = await getMediaReference(namespace, key, {
          timeoutMs: MEDIA_READ_TIMEOUT_MS,
        });
        if (sameTagIdSet(current.ref.tags, tagIds)) return current;
      } catch {
        // A read that also fails cannot confirm the write.
      }
    }
    throw error;
  }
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
