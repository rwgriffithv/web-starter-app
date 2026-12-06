const DEFAULT_MEDIA_SERVICE_URL = "http://media:8081";

export type MediaKind = "image" | "video" | "audio" | "document";
export type MediaVisibility = "public" | "private";

export interface MediaMetadata {
  id: string;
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

async function mediaFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${serviceUrl()}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${apiToken()}`,
      ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Media service request failed (${response.status}): ${await response.text()}`);
  }
  return (await response.json()) as T;
}

export function publicMediaUrl(hash: string, file: string): string {
  return `/media/public/${hash}/${file}`;
}

export function createUploadGrant(maxBytes?: number, ttl?: number): Promise<UploadGrant> {
  return mediaFetch<UploadGrant>("/media/api/v1/upload-grants", {
    method: "POST",
    body: JSON.stringify({ maxBytes, ttl }),
  });
}

export function signMediaUrl(hash: string, file: string, ttl?: number): Promise<SignedMediaUrl> {
  return mediaFetch<SignedMediaUrl>(`/media/api/v1/media/${hash}/sign`, {
    method: "POST",
    body: JSON.stringify({ file, ttl }),
  });
}

export function getMediaMetadata(hash: string): Promise<MediaMetadata> {
  return mediaFetch<MediaMetadata>(`/media/api/v1/media/${hash}`);
}

export function listMedia(options: { limit?: number; offset?: number; kind?: MediaKind; visibility?: MediaVisibility } = {}): Promise<MediaList> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.kind) params.set("kind", options.kind);
  if (options.visibility) params.set("visibility", options.visibility);
  const query = params.toString();
  return mediaFetch<MediaList>(`/media/api/v1/media${query ? `?${query}` : ""}`);
}

export function deleteMedia(hash: string, purge = false): Promise<{ success: boolean; purged: boolean }> {
  return mediaFetch<{ success: boolean; purged: boolean }>(
    `/media/api/v1/media/${hash}${purge ? "?purge=true" : ""}`,
    { method: "DELETE" },
  );
}

export function getMediaSettings(): Promise<MediaSettings> {
  return mediaFetch<MediaSettings>("/media/api/v1/settings");
}

export function updateMediaSettings(patch: Record<string, number>): Promise<{ settings: Record<string, number> }> {
  return mediaFetch<{ settings: Record<string, number> }>("/media/api/v1/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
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
      "x-filename": options.filename,
      "x-visibility": options.visibility,
      ...(options.allowedKinds ? { "x-allowed-kinds": options.allowedKinds.join(",") } : {}),
    },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" };
  return mediaFetch<MediaMetadata>("/media/api/v1/media", init);
}
