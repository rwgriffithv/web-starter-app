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
  deletedAt: string | null;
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
    isNullableString(value.deletedAt)
  );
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

export function deleteMedia(mediaId: string, purge = false): Promise<{ success: boolean; purged: boolean }> {
  return mediaFetch<{ success: boolean; purged: boolean }>(
    `/media/api/v1/media/${mediaId}${purge ? "?purge=true" : ""}`,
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
