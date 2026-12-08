const DEFAULT_MEDIA_SERVICE_URL = "http://media:8081";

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

export type MediaKind = "image" | "video" | "audio" | "document";
export type MediaVisibility = "public" | "private";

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
export interface MediaReference {
  namespace: string;
  key: string;
  assetId: string;
  payload: unknown;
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

export interface UploadGrant {
  token: string;
  maxBytes: number;
  exp: number;
  uploadUrl: string;
}

export interface SignedMediaUrl {
  url: string;
  exp: number;
  ttl: number;
}

export interface MediaList {
  items: MediaMetadata[];
  limit: number;
  offset: number;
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

const MEDIA_KINDS: readonly MediaKind[] = ["image", "video", "audio", "document"];
const MEDIA_VISIBILITIES: readonly MediaVisibility[] = ["public", "private"];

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

function isMediaReference(value: unknown): value is MediaReference {
  if (!isRecord(value)) return false;
  return (
    isString(value.namespace) &&
    isString(value.key) &&
    isString(value.assetId) &&
    "payload" in value &&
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

function isUploadGrant(value: unknown): value is UploadGrant {
  if (!isRecord(value)) return false;
  return (
    isString(value.token) &&
    isFiniteNumber(value.maxBytes) &&
    isFiniteNumber(value.exp) &&
    isString(value.uploadUrl)
  );
}

function isSignedMediaUrl(value: unknown): value is SignedMediaUrl {
  if (!isRecord(value)) return false;
  return isString(value.url) && isFiniteNumber(value.exp) && isFiniteNumber(value.ttl);
}

function isMediaList(value: unknown): value is MediaList {
  if (!isRecord(value)) return false;
  return (
    isArrayOf(value.items, isMediaMetadata) &&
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

function isDeleteResult(value: unknown): value is { success: boolean; purged: boolean } {
  return isRecord(value) && isBoolean(value.success) && isBoolean(value.purged);
}

function isSettingsResponse(value: unknown): value is { settings: Record<string, number> } {
  return isRecord(value) && isNumberRecord(value.settings);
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

  constructor(status: number, body: string) {
    super(`Media service request failed (${status}): ${body}`);
    this.name = "MediaServiceError";
    this.status = status;
    this.body = body;
  }
}

type Guard<T> = (value: unknown) => value is T;

async function mediaFetch<T>(path: string, init: RequestInit, guard: Guard<T>): Promise<T> {
  const response = await fetch(`${serviceUrl()}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${apiToken()}`,
      ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new MediaServiceError(response.status, await response.text());
  }
  const payload: unknown = await response.json();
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

export function getMediaReference(namespace: string, key: string): Promise<MediaReferenceResponse> {
  return mediaFetch<MediaReferenceResponse>(referencePath(namespace, key), {}, isMediaReferenceResponse);
}

export function putMediaReference(
  namespace: string,
  key: string,
  assetId: string,
  payload: unknown,
): Promise<MediaReferenceResponse> {
  return mediaFetch<MediaReferenceResponse>(
    referencePath(namespace, key),
    {
      method: "PUT",
      body: JSON.stringify({ assetId, payload }),
    },
    isMediaReferenceResponse,
  );
}

export function deleteMediaReference(
  namespace: string,
  key: string,
): Promise<DeleteReferenceResult> {
  return mediaFetch<DeleteReferenceResult>(
    referencePath(namespace, key),
    { method: "DELETE" },
    isDeleteReferenceResult,
  );
}

export function createUploadGrant(maxBytes?: number, ttl?: number): Promise<UploadGrant> {
  return mediaFetch<UploadGrant>(
    "/media/api/v1/upload-grants",
    {
      method: "POST",
      body: JSON.stringify({ maxBytes, ttl }),
    },
    isUploadGrant,
  );
}

export function signMediaUrl(mediaId: string, file: string, ttl?: number): Promise<SignedMediaUrl> {
  return mediaFetch<SignedMediaUrl>(
    `/media/api/v1/media/${mediaId}/sign`,
    {
      method: "POST",
      body: JSON.stringify({ file, ttl }),
    },
    isSignedMediaUrl,
  );
}

export function listMedia(options: { limit?: number; offset?: number; kind?: MediaKind; visibility?: MediaVisibility } = {}): Promise<MediaList> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.kind) params.set("kind", options.kind);
  if (options.visibility) params.set("visibility", options.visibility);
  const query = params.toString();
  return mediaFetch<MediaList>(
    `/media/api/v1/media${query ? `?${query}` : ""}`,
    {},
    isMediaList,
  );
}

// Deletes an unreferenced asset. Normal replacement/deletion is a reference
// operation; this is cleanup for rejected uploads or failed reference writes.
export function deleteMedia(mediaId: string): Promise<{ success: boolean; purged: boolean }> {
  return mediaFetch<{ success: boolean; purged: boolean }>(
    `/media/api/v1/media/${mediaId}`,
    { method: "DELETE" },
    isDeleteResult,
  );
}

export function getMediaSettings(): Promise<MediaSettings> {
  return mediaFetch<MediaSettings>("/media/api/v1/settings", {}, isMediaSettings);
}

export function updateMediaSettings(patch: Record<string, number>): Promise<{ settings: Record<string, number> }> {
  return mediaFetch<{ settings: Record<string, number> }>(
    "/media/api/v1/settings",
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
    isSettingsResponse,
  );
}

export interface UploadMediaOptions {
  filename: string;
  contentType: string;
  visibility: MediaVisibility;
  allowedKinds?: MediaKind[];
}

export function uploadMedia(
  body: ReadableStream<Uint8Array>,
  options: UploadMediaOptions,
): Promise<MediaMetadata> {
  const init = {
    method: "POST",
    headers: {
      "content-type": options.contentType,
      // HTTP header values are ByteStrings. Base64url carries the UTF-8 name
      // through the app/Go boundary without relying on proxy charset handling.
      "x-filename-b64": Buffer.from(options.filename, "utf8").toString("base64url"),
      "x-visibility": options.visibility,
      ...(options.allowedKinds ? { "x-allowed-kinds": options.allowedKinds.join(",") } : {}),
    },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" };
  return mediaFetch<MediaMetadata>("/media/api/v1/media", init, isMediaMetadata);
}
