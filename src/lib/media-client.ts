const DEFAULT_MEDIA_SERVICE_URL = "http://media:8081";

import {
  isNonNegativeInteger,
  isMediaManifest,
  isMediaManifestBatch,
  MAX_MEDIA_MANIFEST_BATCH_IDS,
  MEDIA_KINDS,
  MEDIA_VISIBILITIES,
  type MediaKind,
  type MediaManifest,
  type MediaManifestBatch,
  type MediaVisibility,
} from "./media-manifest";
import {
  isArrayOf,
  isBoolean,
  isFiniteNumber,
  isNullableNumber,
  isNullableString,
  isNumberRecord,
  isRecord,
  isString,
} from "./guards";
import { MEDIA_TAG_ID_PATTERN } from "./media-admin-types";

export { isMediaManifest } from "./media-manifest";
export { MEDIA_TAG_ID_PATTERN } from "./media-admin-types";
export type {
  MediaAudioEntry,
  MediaAudioVariant,
  MediaDerivativeStatus,
  MediaImageFileEntry,
  MediaImageFormat,
  MediaImageFormatSet,
  MediaImageSet,
  MediaKind,
  MediaManifest,
  MediaVideoEntry,
  MediaVideoVariant,
  MediaVisibility,
} from "./media-manifest";

/** Shared budget for interactive reads (stats, settings, references, capabilities). */
export const MEDIA_READ_TIMEOUT_MS = 3000;

/** Default budget for ordinary media mutations and non-interactive reads. */
export const MEDIA_MUTATION_TIMEOUT_MS = 10_000;

/** Minimum budget for a streamed upload; the route can derive a larger one. */
export const MEDIA_UPLOAD_TIMEOUT_MS = 10 * 60_000;

// Match the media server's read-timeout floor (256 KiB/s) so a slow but valid
// upload is not aborted earlier than the service itself would give up.
const MIN_UPLOAD_BYTES_PER_SECOND = 256 * 1024;

export function mediaUploadTimeoutMs(maxUploadMb: number): number {
  const bytes = Math.max(1, maxUploadMb) * 1024 * 1024;
  const derived = Math.ceil((bytes / MIN_UPLOAD_BYTES_PER_SECOND) * 1000);
  return Math.max(MEDIA_UPLOAD_TIMEOUT_MS, derived);
}

export interface MediaRequestOptions {
  timeoutMs?: number;
}

export interface MediaMetadata {
  id: string;
  blobId: string;
  originalName: string;
  mime: string;
  ext: string;
  size: number;
  width: number | null;
  height: number | null;
  kind: MediaKind;
  visibility: MediaVisibility;
  createdAt: string;
  referenced: boolean;
  referencedAt: string | null;
  unreferencedAt: string | null;
}

// A media-side reference is an app-owned key that keeps an asset live. The
// payload is opaque JSON owned by the caller; the service never interprets it.
// Tags belong to the reference (never to the asset) and are always present.
export interface MediaReferenceTag {
  id: string;
  name: string;
}

export interface MediaReference {
  namespace: string;
  key: string;
  assetId: string;
  payload: unknown;
  tags: MediaReferenceTag[];
  createdAt: string;
  updatedAt: string;
}

export interface MediaReferenceResponse {
  ref: MediaReference;
  asset: MediaMetadata;
}

export interface DeleteReferenceResult {
  success: boolean;
}

export interface MediaReferenceList {
  items: MediaReferenceResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface MediaTag {
  id: string;
  namespace: string;
  name: string;
  referenceCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaTagList {
  items: MediaTag[];
  total: number;
  limit: number;
  offset: number;
}

export type DeleteTagResult = DeleteReferenceResult;

export interface DeleteMediaResult {
  success: boolean;
  purged: boolean;
}

export interface SettingsUpdateResult {
  settings: Record<string, number>;
}

// The wire names are intentionally inverted: media is the referenced-asset
// count (the admin UI's "media" gauge) and assets is the total asset-row count.
export interface MediaDerivativeStats {
  pending: number;
  running: number;
  ready: number;
  failed: number;
  bytes: number;
}

export interface MediaStorageStats {
  bytes: number;
  media: number;
  assets: number;
  derivatives: MediaDerivativeStats;
}

export interface MediaCounters {
  requests: number;
  rateLimited: number;
  overloaded: number;
  uploadsCompleted: number;
  transforms: number;
}

export interface MediaMaintenance {
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastError?: string;
  runs: number;
  failures: number;
  missingFiles: number;
}

export interface MediaStats {
  uptimeSeconds: number;
  counters: MediaCounters;
  storage: MediaStorageStats;
  settings: Record<string, number>;
  maintenance: MediaMaintenance;
  pendingFileDeletions: number;
  references: number;
  missingFiles: number;
}

export interface MediaSettingDefinition {
  key: string;
  label: string;
  default: number;
  min: number;
  max: number;
  unit?: string;
}

export interface VariantConfig {
  name: string;
  width: number;
}

export interface MediaSettings {
  settings: Record<string, number>;
  definitions: MediaSettingDefinition[];
  variants: VariantConfig[];
}

function isMediaMetadata(value: unknown): value is MediaMetadata {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    isString(value.blobId) &&
    isString(value.originalName) &&
    isString(value.mime) &&
    isString(value.ext) &&
    isFiniteNumber(value.size) &&
    isNullableNumber(value.width) &&
    isNullableNumber(value.height) &&
    isString(value.kind) &&
    MEDIA_KINDS.includes(value.kind as MediaKind) &&
    isString(value.visibility) &&
    MEDIA_VISIBILITIES.includes(value.visibility as MediaVisibility) &&
    isString(value.createdAt) &&
    isBoolean(value.referenced) &&
    isNullableString(value.referencedAt) &&
    isNullableString(value.unreferencedAt)
  );
}

function isMediaReferenceTag(value: unknown): value is MediaReferenceTag {
  return (
    isRecord(value) &&
    isString(value.id) &&
    MEDIA_TAG_ID_PATTERN.test(value.id) &&
    isString(value.name)
  );
}

function isMediaReference(value: unknown): value is MediaReference {
  if (!isRecord(value)) return false;
  return (
    isString(value.namespace) &&
    isString(value.key) &&
    isString(value.assetId) &&
    "payload" in value &&
    isArrayOf(value.tags, isMediaReferenceTag) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

function isMediaReferenceResponse(value: unknown): value is MediaReferenceResponse {
  return (
    isRecord(value) &&
    isMediaReference(value.ref) &&
    isMediaMetadata(value.asset)
  );
}

function isDeleteReferenceResult(value: unknown): value is DeleteReferenceResult {
  return isRecord(value) && isBoolean(value.success);
}

function isMediaReferenceList(value: unknown): value is MediaReferenceList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isMediaReferenceResponse) &&
    isFiniteNumber(value.total) &&
    isFiniteNumber(value.limit) &&
    isFiniteNumber(value.offset)
  );
}

export function isMediaTag(value: unknown): value is MediaTag {
  if (!isRecord(value)) return false;
  return (
    isString(value.id) &&
    MEDIA_TAG_ID_PATTERN.test(value.id) &&
    isString(value.namespace) &&
    isString(value.name) &&
    isNonNegativeInteger(value.referenceCount) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

function isMediaTagList(value: unknown): value is MediaTagList {
  return (
    isRecord(value) &&
    isArrayOf(value.items, isMediaTag) &&
    isFiniteNumber(value.total) &&
    isFiniteNumber(value.limit) &&
    isFiniteNumber(value.offset)
  );
}

function isMediaSettingDefinition(value: unknown): value is MediaSettingDefinition {
  if (!isRecord(value)) return false;
  return (
    isString(value.key) &&
    isString(value.label) &&
    isFiniteNumber(value.default) &&
    isFiniteNumber(value.min) &&
    isFiniteNumber(value.max) &&
    (value.unit === undefined || isString(value.unit))
  );
}

function isVariantConfig(value: unknown): value is VariantConfig {
  return isRecord(value) && isString(value.name) && isFiniteNumber(value.width);
}

function isMediaSettings(value: unknown): value is MediaSettings {
  if (!isRecord(value)) return false;
  return (
    isNumberRecord(value.settings) &&
    isArrayOf(value.definitions, isMediaSettingDefinition) &&
    isArrayOf(value.variants, isVariantConfig)
  );
}

function isDeleteMediaResult(value: unknown): value is DeleteMediaResult {
  return isRecord(value) && isBoolean(value.success) && isBoolean(value.purged);
}

function isSettingsUpdateResult(value: unknown): value is SettingsUpdateResult {
  return isRecord(value) && isNumberRecord(value.settings);
}

function isMediaDerivativeStats(value: unknown): value is MediaDerivativeStats {
  if (!isRecord(value)) return false;
  return (
    isNonNegativeInteger(value.pending) &&
    isNonNegativeInteger(value.running) &&
    isNonNegativeInteger(value.ready) &&
    isNonNegativeInteger(value.failed) &&
    isNonNegativeInteger(value.bytes)
  );
}

function isMediaStorageStats(value: unknown): value is MediaStorageStats {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.bytes) &&
    isFiniteNumber(value.media) &&
    isFiniteNumber(value.assets) &&
    isMediaDerivativeStats(value.derivatives)
  );
}

function isMediaCounters(value: unknown): value is MediaCounters {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.requests) &&
    isFiniteNumber(value.rateLimited) &&
    isFiniteNumber(value.overloaded) &&
    isFiniteNumber(value.uploadsCompleted) &&
    isFiniteNumber(value.transforms)
  );
}

function isMediaMaintenance(value: unknown): value is MediaMaintenance {
  if (!isRecord(value)) return false;
  return (
    isNullableString(value.lastRunAt) &&
    isNullableString(value.lastSuccessAt) &&
    (value.lastError === undefined || isString(value.lastError)) &&
    isFiniteNumber(value.runs) &&
    isFiniteNumber(value.failures) &&
    isFiniteNumber(value.missingFiles)
  );
}

function isMediaStats(value: unknown): value is MediaStats {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.uptimeSeconds) &&
    isMediaCounters(value.counters) &&
    isMediaStorageStats(value.storage) &&
    isNumberRecord(value.settings) &&
    isMediaMaintenance(value.maintenance) &&
    isFiniteNumber(value.pendingFileDeletions) &&
    isFiniteNumber(value.references) &&
    isFiniteNumber(value.missingFiles)
  );
}

function serviceUrl(): string {
  return process.env.MEDIA_SERVICE_URL || DEFAULT_MEDIA_SERVICE_URL;
}

function apiToken(): string {
  const token = process.env.MEDIA_API_TOKEN;
  if (!token) {
    throw new Error("MEDIA_API_TOKEN is not configured");
  }
  return token;
}

export class MediaServiceError extends Error {
  readonly status: number;
  readonly body: string;
  readonly timedOut: boolean;

  constructor(status: number, body: string, options: { timedOut?: boolean } = {}) {
    super(`Media service request failed (${status}): ${body}`);
    this.name = "MediaServiceError";
    this.status = status;
    this.body = body;
    this.timedOut = options.timedOut ?? false;
  }
}

/** Extract the stable error code prefix from a media-service JSON error body. */
export function mediaServiceErrorCode(error: MediaServiceError): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(error.body);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isString(parsed.error)) return null;
  const code = parsed.error.trim().split(/[\s:]/, 1)[0];
  return code && code.length > 0 ? code : null;
}

type Guard<T> = (value: unknown) => value is T;

interface MediaFetchInit extends RequestInit {
  /** Abort the request after this many milliseconds. */
  timeoutMs?: number;
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

function mediaBodyError(error: unknown): MediaServiceError {
  if (error instanceof SyntaxError) {
    return new MediaServiceError(0, "invalid media service response");
  }
  const timedOut = isTimeoutError(error);
  return new MediaServiceError(0, timedOut ? "media service timeout" : "media service unavailable", {
    timedOut,
  });
}

async function mediaFetch<T>(path: string, init: MediaFetchInit, guard: Guard<T>): Promise<T> {
  const { timeoutMs, ...requestInit } = init;
  const token = apiToken();
  let response: Response;
  try {
    response = await fetch(`${serviceUrl()}${path}`, {
      ...requestInit,
      headers: {
        authorization: `Bearer ${token}`,
        ...(requestInit.body !== undefined ? { "content-type": "application/json" } : {}),
        ...requestInit.headers,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs ?? MEDIA_MUTATION_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = isTimeoutError(error);
    throw new MediaServiceError(0, timedOut ? "media service timeout" : "media service unavailable", {
      timedOut,
    });
  }
  if (!response.ok) {
    let body = "response body unreadable";
    try {
      body = await response.text();
    } catch {
      // Keep the status and the generic marker; the body is diagnostic only.
    }
    throw new MediaServiceError(response.status, body);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw mediaBodyError(error);
  }
  if (!guard(payload)) {
    throw new MediaServiceError(0, "invalid media service response");
  }
  return payload;
}

export function publicMediaUrl(mediaId: string, file: string): string {
  return `/media/public/${mediaId}/${file}`;
}

// Deployment-wide namespace for this app's references. Keys are app-owned and
// namespace isolation lets several apps share one media service.
export function mediaReferenceNamespace(): string {
  return process.env.MEDIA_REF_NAMESPACE || "web-starter-app";
}

function referencePath(namespace: string, key: string): string {
  return `/media/api/v1/refs/${encodeURIComponent(namespace)}/${encodeURIComponent(key)}`;
}

export function getMediaAsset(
  mediaId: string,
  options: MediaRequestOptions = {},
): Promise<MediaMetadata> {
  return mediaFetch<MediaMetadata>(
    `/media/api/v1/media/${encodeURIComponent(mediaId)}`,
    { ...options },
    isMediaMetadata,
  );
}

export function getMediaManifest(
  assetId: string,
  options: MediaRequestOptions = {},
): Promise<MediaManifest> {
  return mediaFetch<MediaManifest>(
    `/media/api/v1/manifests/${encodeURIComponent(assetId)}`,
    { timeoutMs: options.timeoutMs ?? MEDIA_READ_TIMEOUT_MS },
    isMediaManifest,
  );
}

/**
 * Fetch manifests in bounded batches. The server validates the whole request,
 * dedupes preserving order, and omits missing assets; larger lists are split
 * into bounded requests so callers never exceed the endpoint limit.
 */
export async function getMediaManifests(
  assetIds: string[],
  options: MediaRequestOptions = {},
): Promise<MediaManifest[]> {
  if (assetIds.length === 0) return [];
  const items: MediaManifest[] = [];
  for (let offset = 0; offset < assetIds.length; offset += MAX_MEDIA_MANIFEST_BATCH_IDS) {
    const chunk = assetIds.slice(offset, offset + MAX_MEDIA_MANIFEST_BATCH_IDS);
    const response = await mediaFetch<MediaManifestBatch>(
      "/media/api/v1/manifests",
      {
        method: "POST",
        body: JSON.stringify({ assetIds: chunk }),
        timeoutMs: options.timeoutMs ?? MEDIA_READ_TIMEOUT_MS,
      },
      isMediaManifestBatch,
    );
    items.push(...response.items);
  }
  return items;
}

export interface MediaReferenceListOptions extends MediaRequestOptions {
  limit?: number;
  offset?: number;
  tag?: string;
  q?: string;
  visibility?: MediaVisibility;
  kinds?: MediaKind[];
}

/**
 * List reference/asset pairs in one namespace with an exact key prefix and
 * optional tag/search/visibility/kind filters. This is management metadata for
 * parent-owned library pages; the media capability still authorizes each read.
 */
export function listMediaReferences(
  namespace: string,
  prefix?: string,
  options: MediaReferenceListOptions = {},
): Promise<MediaReferenceList> {
  const params = new URLSearchParams({ namespace });
  if (prefix !== undefined) params.set("prefix", prefix);
  if (options.tag !== undefined) params.set("tag", options.tag);
  if (options.q !== undefined) params.set("q", options.q);
  if (options.visibility !== undefined) params.set("visibility", options.visibility);
  for (const kind of options.kinds ?? []) params.append("kind", kind);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  return mediaFetch<MediaReferenceList>(
    `/media/api/v1/refs?${params.toString()}`,
    { timeoutMs: options.timeoutMs ?? MEDIA_READ_TIMEOUT_MS },
    isMediaReferenceList,
  );
}

export interface MediaTagListOptions extends MediaRequestOptions {
  q?: string;
  limit?: number;
  offset?: number;
}

export function listMediaTags(
  namespace: string,
  options: MediaTagListOptions = {},
): Promise<MediaTagList> {
  const params = new URLSearchParams({ namespace });
  if (options.q !== undefined) params.set("q", options.q);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  return mediaFetch<MediaTagList>(
    `/media/api/v1/tags?${params.toString()}`,
    { timeoutMs: options.timeoutMs ?? MEDIA_READ_TIMEOUT_MS },
    isMediaTagList,
  );
}

export function getMediaTag(
  tagId: string,
  options: MediaRequestOptions = {},
): Promise<MediaTag> {
  return mediaFetch<MediaTag>(
    `/media/api/v1/tags/${encodeURIComponent(tagId)}`,
    { timeoutMs: options.timeoutMs ?? MEDIA_READ_TIMEOUT_MS },
    isMediaTag,
  );
}

export function createMediaTag(namespace: string, name: string): Promise<MediaTag> {
  return mediaFetch<MediaTag>(
    "/media/api/v1/tags",
    {
      method: "POST",
      body: JSON.stringify({ namespace, name }),
    },
    isMediaTag,
  );
}

export function renameMediaTag(tagId: string, name: string): Promise<MediaTag> {
  return mediaFetch<MediaTag>(
    `/media/api/v1/tags/${encodeURIComponent(tagId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name }),
    },
    isMediaTag,
  );
}

export function deleteMediaTag(tagId: string): Promise<DeleteTagResult> {
  return mediaFetch<DeleteTagResult>(
    `/media/api/v1/tags/${encodeURIComponent(tagId)}`,
    { method: "DELETE" },
    isDeleteReferenceResult,
  );
}

export function getMediaReference(
  namespace: string,
  key: string,
  options: MediaRequestOptions = {},
): Promise<MediaReferenceResponse> {
  return mediaFetch<MediaReferenceResponse>(
    referencePath(namespace, key),
    { ...options },
    isMediaReferenceResponse,
  );
}

export function putMediaReference(
  namespace: string,
  key: string,
  assetId: string,
  payload: unknown,
  tags?: string[],
): Promise<MediaReferenceResponse> {
  const body = tags === undefined ? { assetId, payload } : { assetId, payload, tags };
  return mediaFetch<MediaReferenceResponse>(
    referencePath(namespace, key),
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
    isMediaReferenceResponse,
  );
}

export function replaceMediaReferenceTags(
  namespace: string,
  key: string,
  tagIds: string[],
): Promise<MediaReferenceResponse> {
  return mediaFetch<MediaReferenceResponse>(
    `${referencePath(namespace, key)}/tags`,
    {
      method: "PUT",
      body: JSON.stringify({ tagIds }),
    },
    isMediaReferenceResponse,
  );
}

export async function deleteMediaReference(
  namespace: string,
  key: string,
): Promise<DeleteReferenceResult> {
  try {
    return await mediaFetch<DeleteReferenceResult>(
      referencePath(namespace, key),
      { method: "DELETE" },
      isDeleteReferenceResult,
    );
  } catch (error) {
    // Deleting an absent reference is the same end state.
    if (error instanceof MediaServiceError && error.status === 404) {
      return { success: true };
    }
    throw error;
  }
}

// Deletes an unreferenced asset. Normal replacement/deletion is a reference
// operation; this is cleanup for rejected uploads or failed reference writes.
export async function deleteMedia(mediaId: string): Promise<DeleteMediaResult> {
  try {
    return await mediaFetch<DeleteMediaResult>(
      `/media/api/v1/media/${mediaId}`,
      { method: "DELETE" },
      isDeleteMediaResult,
    );
  } catch (error) {
    // A retry after a lost response is the same end state.
    if (error instanceof MediaServiceError && error.status === 404) {
      return { success: true, purged: false };
    }
    throw error;
  }
}

export function getMediaSettings(): Promise<MediaSettings> {
  return mediaFetch<MediaSettings>(
    "/media/api/v1/settings",
    { timeoutMs: MEDIA_READ_TIMEOUT_MS },
    isMediaSettings,
  );
}

export function updateMediaSettings(patch: Record<string, number>): Promise<SettingsUpdateResult> {
  return mediaFetch<SettingsUpdateResult>(
    "/media/api/v1/settings",
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
    isSettingsUpdateResult,
  );
}

export function getMediaStats(): Promise<MediaStats> {
  return mediaFetch<MediaStats>(
    "/media/api/v1/stats",
    { timeoutMs: MEDIA_READ_TIMEOUT_MS },
    isMediaStats,
  );
}

export interface UploadMediaOptions {
  filename: string;
  contentType: string;
  visibility: MediaVisibility;
  allowedKinds?: MediaKind[];
  timeoutMs?: number;
}

export function uploadMedia(
  body: ReadableStream<Uint8Array>,
  options: UploadMediaOptions,
): Promise<MediaMetadata> {
  const { timeoutMs, ...uploadOptions } = options;
  const init = {
    method: "POST",
    headers: {
      "content-type": uploadOptions.contentType,
      // HTTP header values are ByteStrings. Base64url carries the UTF-8 name
      // through the app/Go boundary without relying on proxy charset handling.
      "x-filename-b64": Buffer.from(uploadOptions.filename, "utf8").toString("base64url"),
      "x-visibility": uploadOptions.visibility,
      ...(uploadOptions.allowedKinds && uploadOptions.allowedKinds.length > 0
        ? { "x-allowed-kinds": uploadOptions.allowedKinds.join(",") }
        : {}),
    },
    body,
    duplex: "half",
    timeoutMs: timeoutMs ?? MEDIA_UPLOAD_TIMEOUT_MS,
  } as RequestInit & { duplex: "half"; timeoutMs: number };
  return mediaFetch<MediaMetadata>("/media/api/v1/media", init, isMediaMetadata);
}
