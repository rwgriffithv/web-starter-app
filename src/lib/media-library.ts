import { isRecord, isString } from "./guards";
import {
  listMediaReferences,
  MEDIA_READ_TIMEOUT_MS,
  mediaReferenceNamespace,
  type MediaKind,
} from "./media-client";
import { logServerFailure } from "./observability";

/** The demo library is one app-owned namespace plus a key prefix. */
export const LIBRARY_REFERENCE_PREFIX = "library:";

const LIBRARY_PAGE_SIZE = 200;
const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio", "document"];

/** The reference payload this app owns; media treats it as opaque JSON. */
export interface LibraryPayload {
  file: string;
  kind: MediaKind;
  mime: string;
}

export interface LibraryItem extends LibraryPayload {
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

export function parseLibraryPayload(value: unknown): LibraryPayload | null {
  if (!isRecord(value)) return null;
  if (
    isString(value.file) &&
    FILE_PATTERN.test(value.file) &&
    isString(value.kind) &&
    MEDIA_KINDS.includes(value.kind as MediaKind) &&
    isString(value.mime)
  ) {
    return { file: value.file, kind: value.kind as MediaKind, mime: value.mime };
  }
  return null;
}

/**
 * List the demo library through the management API. Malformed references are
 * skipped and logged rather than rendering a broken grid; the namespace
 * capability still bounds the actual private reads.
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
      const payload = parseLibraryPayload(entry.ref.payload);
      if (!payload || entry.ref.assetId !== entry.asset.id) {
        logServerFailure(
          "library reference read",
          new Error(`invalid payload or asset mismatch for "${entry.ref.key}"`),
        );
        continue;
      }
      items.push({
        key: entry.ref.key,
        mediaId: entry.asset.id,
        file: payload.file,
        kind: payload.kind,
        mime: payload.mime,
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
