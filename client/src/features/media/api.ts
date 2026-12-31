import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut, apiRequest } from "@/api/client";

export { ApiError };
import { isFiniteNumber, isNumberRecord, isRecord, isString } from "@/lib/guards";
import {
  MEDIA_PICKER_PAGE_SIZE,
  MEDIA_PICKER_TAG_PAGE_SIZE,
  MEDIA_TAG_ID_PATTERN,
  MEDIA_TAG_PAGE_SIZE,
  type MediaPickerBrowseInput,
  type MediaPickerBrowseItem,
  type MediaPickerBrowseResult,
  type MediaPickerReconcileInput,
  type MediaPickerReconcileResult,
  type MediaPickerSelectInput,
  type MediaPickerSelectResult,
  type MediaPickerTagOption,
  type MediaPickerTagPage,
  type MediaReferenceTagView,
  type MediaTagListInput,
  type MediaTagPageView,
  type MediaTagView,
} from "@/lib/media-admin-types";
import {
  isMediaKind,
  isMediaManifest,
  isMediaManifestBatch,
  isNonNegativeInteger,
  MEDIA_ID_PATTERN,
  type MediaKind,
  type MediaManifest,
  type MediaVisibility,
} from "@/lib/media-manifest";
import type {
  AdminMediaLibraryData,
  AdminMediaPageData,
  MediaAssetDetailData,
  MediaBackgroundRef,
  MediaLibraryCardView,
  MediaLibraryItem,
  MediaLibraryPage,
  MediaLibraryQuery,
  MediaPickerPreload,
  MediaSettingDefinition,
  MediaSettings,
  MediaTagQuery,
  MediaUploadResult,
  MediaUploadState,
  MediaUploadStatus,
  UploadCapability,
  UploadCapabilityRequest,
} from "./types";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  mediaFileUrl,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { formatUploadTimeout } from "./uploadErrors";

function invalid(): never {
  throw new ApiError(200, "invalid_response");
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value > 0;
}

function isVisibility(value: unknown): value is MediaVisibility {
  return value === "public" || value === "private";
}

function parseTagView(value: unknown): MediaTagView {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !MEDIA_TAG_ID_PATTERN.test(value.id) ||
    !isString(value.namespace) ||
    !isString(value.name) ||
    !isNonNegativeInteger(value.referenceCount) ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt)
  ) {
    invalid();
  }
  return {
    id: value.id,
    namespace: value.namespace,
    name: value.name,
    referenceCount: value.referenceCount,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function parseReferenceTag(value: unknown): MediaReferenceTagView {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !MEDIA_TAG_ID_PATTERN.test(value.id) ||
    !isString(value.name)
  ) {
    invalid();
  }
  return { id: value.id, name: value.name };
}

function parseReferenceTags(value: unknown): MediaReferenceTagView[] {
  if (!Array.isArray(value)) invalid();
  return value.map(parseReferenceTag);
}

function parseTagPage(raw: unknown): MediaTagPageView {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.items) ||
    !isNonNegativeInteger(raw.total) ||
    !isPositiveInteger(raw.limit) ||
    !isNonNegativeInteger(raw.offset)
  ) {
    invalid();
  }
  return {
    items: raw.items.map(parseTagView),
    total: raw.total,
    limit: raw.limit,
    offset: raw.offset,
  };
}

function parsePickerTagOption(value: unknown): MediaPickerTagOption {
  if (
    !isRecord(value) ||
    !isString(value.id) ||
    !MEDIA_TAG_ID_PATTERN.test(value.id) ||
    !isString(value.name) ||
    !isNonNegativeInteger(value.referenceCount)
  ) {
    invalid();
  }
  return { id: value.id, name: value.name, referenceCount: value.referenceCount };
}

function parsePickerTagPage(raw: unknown): MediaPickerTagPage {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.items) ||
    !isNonNegativeInteger(raw.total) ||
    !isPositiveInteger(raw.limit) ||
    !isNonNegativeInteger(raw.offset)
  ) {
    invalid();
  }
  return {
    items: raw.items.map(parsePickerTagOption),
    total: raw.total,
    limit: raw.limit,
    offset: raw.offset,
  };
}

function parsePickerBrowseItem(value: unknown): MediaPickerBrowseItem {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isString(value.assetId) ||
    !MEDIA_ID_PATTERN.test(value.assetId) ||
    !isString(value.originalName) ||
    !isMediaKind(value.kind) ||
    !isVisibility(value.visibility)
  ) {
    invalid();
  }
  return {
    key: value.key,
    assetId: value.assetId,
    originalName: value.originalName,
    kind: value.kind,
    visibility: value.visibility,
    tags: parseReferenceTags(value.tags),
  };
}

function parsePickerBrowseResult(raw: unknown): MediaPickerBrowseResult {
  if (
    !isRecord(raw) ||
    !Array.isArray(raw.items) ||
    !isNonNegativeInteger(raw.total) ||
    !isPositiveInteger(raw.limit) ||
    !isNonNegativeInteger(raw.offset)
  ) {
    invalid();
  }
  return {
    items: raw.items.map(parsePickerBrowseItem),
    total: raw.total,
    limit: raw.limit,
    offset: raw.offset,
  };
}

function parsePickerPreload<T>(
  raw: unknown,
  parseData: (value: unknown) => T,
): MediaPickerPreload<T> {
  if (!isRecord(raw) || typeof raw.unavailable !== "boolean" || !("data" in raw)) invalid();
  return {
    data: raw.data === null ? null : parseData(raw.data),
    unavailable: raw.unavailable,
  };
}

function parseSettingDefinition(value: unknown): MediaSettingDefinition {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isString(value.label) ||
    !isFiniteNumber(value.default) ||
    !isFiniteNumber(value.min) ||
    !isFiniteNumber(value.max) ||
    (value.unit !== undefined && !isString(value.unit))
  ) {
    invalid();
  }
  return {
    key: value.key,
    label: value.label,
    default: value.default,
    min: value.min,
    max: value.max,
    ...(value.unit === undefined ? {} : { unit: value.unit }),
  };
}

function parseMediaSettings(raw: unknown): MediaSettings {
  if (
    !isRecord(raw) ||
    !isNumberRecord(raw.settings) ||
    !Array.isArray(raw.definitions) ||
    !Array.isArray(raw.variants)
  ) {
    invalid();
  }
  const variants = raw.variants.map((variant) => {
    if (!isRecord(variant) || !isString(variant.name) || !isPositiveInteger(variant.width)) {
      invalid();
    }
    return { name: variant.name, width: variant.width };
  });
  return {
    settings: raw.settings,
    definitions: raw.definitions.map(parseSettingDefinition),
    variants,
  };
}

function parseBackgroundRef(raw: unknown, visibility: MediaVisibility): MediaBackgroundRef | null {
  if (raw === null) return null;
  if (!isRecord(raw)) invalid();
  if (!isString(raw.mediaId) || !MEDIA_ID_PATTERN.test(raw.mediaId)) invalid();
  if (!(raw.manifest === null || isMediaManifest(raw.manifest))) invalid();
  if (!(raw.view === null || isRecord(raw.view))) invalid();
  if (!isRecord(raw.urlScope) || raw.urlScope.visibility !== visibility) invalid();
  let capability: string | undefined;
  if (visibility === "private") {
    if (!isString(raw.capability) || !isString(raw.urlScope.capability)) invalid();
    capability = raw.capability;
  } else if (raw.capability !== undefined || raw.urlScope.capability !== undefined) {
    invalid();
  }
  if (raw.manifest === null) {
    if (raw.view !== null) invalid();
    return null;
  }
  return {
    mediaId: raw.mediaId,
    manifest: raw.manifest,
    ...(capability === undefined ? {} : { capability }),
  };
}

function parseAdminMediaPage(raw: unknown): AdminMediaPageData {
  if (!isRecord(raw)) invalid();
  const uploadTimeoutMs = raw.uploadTimeoutMs;
  if (!isPositiveInteger(uploadTimeoutMs)) invalid();
  if (!isPositiveInteger(raw.uploadMaxParallel)) invalid();
  if (!(raw.homeView === null || isRecord(raw.homeView))) invalid();
  return {
    homeBackground: parseBackgroundRef(raw.homeBackground, "public"),
    adminBackground: parseBackgroundRef(raw.adminBackground, "private"),
    adminDelivery: parseBackgroundRef(raw.adminDelivery, "private"),
    homePicker: parsePickerPreload(raw.homePicker, parsePickerBrowseResult),
    adminPicker: parsePickerPreload(raw.adminPicker, parsePickerBrowseResult),
    pickerTags: parsePickerPreload(raw.pickerTags, parsePickerTagPage),
    mediaSettings: raw.mediaSettings === null ? null : parseMediaSettings(raw.mediaSettings),
    uploadTimeoutMs,
  };
}

function parseLibraryItem(value: unknown): MediaLibraryItem {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isString(value.originalName) ||
    !isString(value.ext) ||
    !isString(value.mime) ||
    !isMediaKind(value.kind) ||
    !isVisibility(value.visibility) ||
    !(value.width === null || isPositiveInteger(value.width)) ||
    !(value.height === null || isPositiveInteger(value.height)) ||
    !isString(value.createdAt)
  ) {
    invalid();
  }
  return {
    key: value.key,
    mediaId: value.mediaId,
    originalName: value.originalName,
    ext: value.ext,
    mime: value.mime,
    kind: value.kind,
    visibility: value.visibility,
    tags: parseReferenceTags(value.tags),
    width: value.width,
    height: value.height,
    createdAt: value.createdAt,
  };
}

function parseLibraryPageShape(value: unknown): MediaLibraryPage {
  if (
    !isRecord(value) ||
    !Array.isArray(value.items) ||
    !isNonNegativeInteger(value.total) ||
    !isPositiveInteger(value.limit) ||
    !isNonNegativeInteger(value.offset)
  ) {
    invalid();
  }
  return {
    items: value.items.map(parseLibraryItem),
    total: value.total,
    limit: value.limit,
    offset: value.offset,
  };
}

function parseManifestMap(raw: unknown): Record<string, MediaManifest> {
  if (!isRecord(raw)) invalid();
  const out: Record<string, MediaManifest> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isMediaManifest(value) || value.assetId !== key) invalid();
    out[key] = value;
  }
  return out;
}

function parseLibraryCard(value: unknown): void {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isString(value.originalName) ||
    !isString(value.kindLabel) ||
    !(value.badge === null || isString(value.badge)) ||
    !(value.view === null || isRecord(value.view)) ||
    !isVisibility(value.visibility)
  ) {
    invalid();
  }
  parseReferenceTags(value.tags);
}

function parseUrlScope(raw: unknown, visibility: MediaVisibility): string | null {
  if (raw === null) return null;
  if (!isRecord(raw) || raw.visibility !== visibility) invalid();
  if (visibility === "public") {
    if (raw.capability !== undefined) invalid();
    return null;
  }
  if (!isString(raw.capability) || raw.capability === "") invalid();
  return raw.capability;
}

function parseAdminMediaLibrary(raw: unknown, query: MediaLibraryQuery): AdminMediaLibraryData {
  if (!isRecord(raw)) invalid();
  if (!isVisibility(raw.visibility) || raw.visibility !== query.visibility) invalid();
  if (!isString(raw.q) || !isString(raw.tag)) invalid();
  if (!isPositiveInteger(raw.page)) invalid();
  if (!isPositiveInteger(raw.maxParallel) || !isPositiveInteger(raw.uploadTimeoutMs)) invalid();
  if (!isNonNegativeInteger(raw.total) || !isNonNegativeInteger(raw.from)) invalid();
  if (!isNonNegativeInteger(raw.to)) invalid();
  if (
    typeof raw.hasPrevious !== "boolean" ||
    typeof raw.hasNext !== "boolean" ||
    typeof raw.pastEnd !== "boolean" ||
    typeof raw.tagFilterUnavailable !== "boolean" ||
    typeof raw.tagsUnavailable !== "boolean"
  ) {
    invalid();
  }
  if (!(raw.listError === null || isString(raw.listError))) invalid();
  if (!Array.isArray(raw.cards)) invalid();
  raw.cards.forEach(parseLibraryCard);
  if (raw.libraryPage !== null) parseLibraryPageShape(raw.libraryPage);
  const page = parseLibraryPageShape(raw);
  const capability = parseUrlScope(raw.urlScope, raw.visibility);
  return {
    visibility: raw.visibility,
    page,
    manifests: parseManifestMap(raw.manifests),
    capability,
    activeTag: raw.activeTag === null ? null : parseTagView(raw.activeTag),
    tagFilterUnavailable: raw.tagFilterUnavailable,
    tagPage: raw.tagPage === null ? null : parseTagPage(raw.tagPage),
    tagsUnavailable: raw.tagsUnavailable,
    uploadMaxParallel: raw.maxParallel,
    uploadTimeoutMs: raw.uploadTimeoutMs,
    listError: raw.listError,
  };
}

function parseAssetDetail(raw: unknown, requestedAssetId: string): MediaAssetDetailData | null {
  if (
    !isRecord(raw) ||
    raw.assetId !== requestedAssetId ||
    !MEDIA_ID_PATTERN.test(requestedAssetId) ||
    typeof raw.unavailable !== "boolean"
  ) {
    invalid();
  }
  if (raw.unavailable) {
    if (!isString(raw.message)) invalid();
    throw new ApiError(503, "media_service_unavailable");
  }
  if (
    !isRecord(raw.reference) ||
    !isRecord(raw.reference.ref) ||
    !isRecord(raw.reference.asset) ||
    !isMediaManifest(raw.manifest) ||
    !isVisibility(raw.visibility)
  ) {
    invalid();
  }
  const ref = raw.reference.ref;
  const asset = raw.reference.asset;
  if (ref.assetId !== requestedAssetId || asset.id !== requestedAssetId) invalid();
  if (raw.manifest.assetId !== requestedAssetId) invalid();
  if (!isString(ref.key) || ref.key === "") invalid();
  if (raw.visibility !== "public" && raw.visibility !== "private") invalid();
  if (raw.visibility !== asset.visibility) invalid();
  if (!(raw.view === null || isRecord(raw.view))) invalid();
  return {
    assetId: requestedAssetId,
    key: ref.key,
    visibility: raw.visibility,
    tags: parseReferenceTags(ref.tags),
    manifest: raw.manifest,
    capability: parseUrlScope(raw.urlScope, raw.visibility),
  };
}

function appendQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function addPickerBrowseQuery(params: URLSearchParams, input: MediaPickerBrowseInput): void {
  params.set("target", input.target);
  if (input.visibility !== undefined) params.set("visibility", input.visibility);
  if (input.q !== undefined && input.q !== "") params.set("q", input.q);
  if (input.tag !== undefined && input.tag !== "") params.set("tag", input.tag);
  if (input.kinds !== undefined) {
    for (const kind of input.kinds) {
      params.append("kinds", kind);
    }
  }
  params.set("offset", String(input.offset ?? 0));
  params.set("limit", String(input.limit ?? MEDIA_PICKER_PAGE_SIZE));
}

function parseAdminBackground(value: unknown): MediaBackgroundRef | null {
  return parseBackgroundRef(value, "private");
}

export async function fetchAdminBackground(
  signal?: AbortSignal,
): Promise<MediaBackgroundRef | null> {
  const payload = await apiGet("/api/admin/backgrounds", signal);
  if (!isRecord(payload) || !("admin" in payload)) invalid();
  return parseAdminBackground(payload.admin);
}

export async function fetchAdminMediaPage(signal?: AbortSignal): Promise<AdminMediaPageData> {
  const raw = await apiGet("/api/admin/media", signal);
  return parseAdminMediaPage(raw);
}

export async function fetchAdminMediaLibrary(
  query: MediaLibraryQuery,
  signal?: AbortSignal,
): Promise<AdminMediaLibraryData> {
  const params = new URLSearchParams();
  params.set("visibility", query.visibility);
  if (query.q !== undefined && query.q !== "") params.set("q", query.q);
  if (query.tag !== undefined && query.tag !== "") params.set("tag", query.tag);
  const offset = query.offset ?? 0;
  if (offset > 0) params.set("offset", String(offset));
  const raw = await apiGet(appendQuery("/api/admin/media/library", params), signal);
  return parseAdminMediaLibrary(raw, query);
}

export async function fetchAdminMediaAsset(
  assetId: string,
  signal?: AbortSignal,
): Promise<MediaAssetDetailData | null> {
  const raw = await apiGet(`/api/admin/media/asset/${encodeURIComponent(assetId)}`, signal);
  return parseAssetDetail(raw, assetId);
}

export async function fetchLibraryTagPage(
  query: MediaTagQuery = {},
  signal?: AbortSignal,
): Promise<MediaTagPageView> {
  const params = new URLSearchParams();
  if (query.q !== undefined && query.q !== "") params.set("q", query.q);
  params.set("limit", String(query.limit ?? MEDIA_TAG_PAGE_SIZE));
  params.set("offset", String(query.offset ?? 0));
  const raw = await apiGet(appendQuery("/api/admin/media/library/tags", params), signal);
  return parseTagPage(raw);
}

export async function createLibraryTag(name: string): Promise<MediaTagView> {
  const raw = await apiPost("/api/admin/media/library/tags", { name });
  return parseTagView(raw);
}

export async function renameLibraryTag(tagId: string, name: string): Promise<MediaTagView> {
  const raw = await apiPatch(`/api/admin/media/library/tags/${encodeURIComponent(tagId)}`, {
    name,
  });
  return parseTagView(raw);
}

export async function deleteLibraryTag(tagId: string): Promise<void> {
  await apiDelete(`/api/admin/media/library/tags/${encodeURIComponent(tagId)}`);
}

export async function setLibraryItemTags(
  mediaId: string,
  tagIds: string[],
): Promise<MediaReferenceTagView[]> {
  const raw = await apiPut(`/api/admin/media/library/items/${encodeURIComponent(mediaId)}/tags`, {
    tagIds,
  });
  if (!isRecord(raw) || !("tags" in raw)) invalid();
  return parseReferenceTags(raw.tags);
}

export async function deleteLibraryItem(mediaId: string): Promise<void> {
  await apiDelete(`/api/admin/media/library/items/${encodeURIComponent(mediaId)}`);
}

export async function clearBackgroundTarget(target: "home" | "admin"): Promise<void> {
  await apiPost("/api/admin/media/backgrounds/clear", { target });
}

export async function saveMediaSettings(patch: Record<string, number>): Promise<void> {
  await apiPatch("/api/admin/media/settings", patch);
}

export async function browseMediaPicker(
  input: MediaPickerBrowseInput,
  signal?: AbortSignal,
): Promise<MediaPickerBrowseResult> {
  const params = new URLSearchParams();
  addPickerBrowseQuery(params, input);
  const raw = await apiGet(appendQuery("/api/admin/media/picker", params), signal);
  return parsePickerBrowseResult(raw);
}

export async function listPickerTags(
  input: MediaTagListInput = {},
  signal?: AbortSignal,
): Promise<MediaPickerTagPage> {
  const params = new URLSearchParams();
  if (input.q !== undefined && input.q !== "") params.set("q", input.q);
  params.set("limit", String(input.limit ?? MEDIA_PICKER_TAG_PAGE_SIZE));
  params.set("offset", String(input.offset ?? 0));
  const raw = await apiGet(appendQuery("/api/admin/media/picker/tags", params), signal);
  return parsePickerTagPage(raw);
}

export async function selectMediaPicker(
  input: MediaPickerSelectInput,
  signal?: AbortSignal,
): Promise<MediaPickerSelectResult> {
  const raw = await apiPost(
    "/api/admin/media/picker/select",
    { assetId: input.assetId, target: input.target },
    signal,
  );
  if (
    !isRecord(raw) ||
    !isString(raw.key) ||
    raw.key === "" ||
    !isString(raw.assetId) ||
    !MEDIA_ID_PATTERN.test(raw.assetId) ||
    raw.assetId !== input.assetId
  ) {
    invalid();
  }
  return { key: raw.key, assetId: raw.assetId };
}

export async function reconcileMediaPickerUpload(
  input: MediaPickerReconcileInput,
  signal?: AbortSignal,
): Promise<MediaPickerReconcileResult> {
  const raw = await apiPost(
    "/api/admin/media/picker/reconcile",
    { assetId: input.assetId, target: input.target, tagIds: input.tagIds },
    signal,
  );
  if (
    !isRecord(raw) ||
    raw.assetId !== input.assetId ||
    raw.target !== input.target ||
    !isString(raw.key) ||
    raw.key === "" ||
    !isString(raw.libraryKey) ||
    raw.libraryKey === ""
  ) {
    invalid();
  }
  return {
    assetId: raw.assetId,
    target: input.target,
    key: raw.key,
    libraryKey: raw.libraryKey,
  };
}

export async function fetchDerivativeStatus(
  assetIds: string[],
  signal?: AbortSignal,
): Promise<MediaManifest[]> {
  const raw = await apiRequest("/api/admin/media/derivative-status", {
    method: "POST",
    body: { assetIds },
    signal,
  });
  if (!isMediaManifestBatch(raw)) invalid();
  return raw.items;
}

export async function fetchPublicBackgroundStatus(
  assetId: string,
  signal?: AbortSignal,
): Promise<MediaManifest[]> {
  const raw = await apiRequest(
    `/api/media/background-status?assetId=${encodeURIComponent(assetId)}`,
    { signal },
  );
  if (!isMediaManifestBatch(raw)) invalid();
  return raw.items;
}

function parsePayloadError(payload: unknown): string | null {
  if (isRecord(payload) && isString(payload.error) && payload.error.length > 0) {
    return payload.error;
  }
  return null;
}

function parseUploadCapability(value: unknown): UploadCapability {
  if (
    !isRecord(value) ||
    !isString(value.token) ||
    value.token === "" ||
    !isPositiveInteger(value.maxBytes) ||
    !isFiniteNumber(value.exp) ||
    !isString(value.uploadUrl) ||
    value.uploadUrl === ""
  ) {
    invalid();
  }
  return {
    token: value.token,
    maxBytes: value.maxBytes,
    exp: value.exp,
    uploadUrl: value.uploadUrl,
  };
}

export async function requestUploadCapability(
  request: UploadCapabilityRequest,
  signal?: AbortSignal,
): Promise<UploadCapability> {
  const payload = await apiRequest("/api/admin/media/upload-capability", {
    method: "POST",
    body: request,
    signal,
  });
  return parseUploadCapability(payload);
}

export type MediaUploadErrorKind =
  | "http"
  | "network"
  | "timeout"
  | "aborted"
  | "invalid_response"
  | "crypto_unavailable";

export interface MediaUploadErrorDetails {
  kind?: MediaUploadErrorKind;
  retryAfterSeconds?: number | null;
  offset?: number | null;
  state?: MediaUploadState | null;
  timedOut?: boolean;
  aborted?: boolean;
}

export class MediaUploadError extends ApiError {
  readonly kind: MediaUploadErrorKind;
  readonly retryAfterSeconds: number | null;
  readonly offset: number | null;
  readonly state: MediaUploadState | null;
  readonly timedOut: boolean;
  readonly aborted: boolean;

  constructor(status: number, code: string, details: MediaUploadErrorDetails = {}) {
    super(status, code);
    this.name = "MediaUploadError";
    this.kind = details.kind ?? (status === 0 ? "network" : "http");
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
    this.offset = details.offset ?? null;
    this.state = details.state ?? null;
    this.timedOut = details.timedOut ?? this.kind === "timeout";
    this.aborted = details.aborted ?? this.kind === "aborted";
  }
}

const MEDIA_UPLOAD_ID_PATTERN = /^[a-f0-9]{32}$/;
const MEDIA_UPLOAD_MAX_CHUNK_SIZE = 32 * 1024 * 1024;
const MEDIA_UPLOAD_MAX_ATTEMPTS = 5;
const MEDIA_UPLOAD_POLL_INITIAL_MS = 250;
const MEDIA_UPLOAD_POLL_MAX_MS = 2000;
const MEDIA_UPLOAD_RETRY_BASE_MS = 250;
const MEDIA_UPLOAD_RETRY_MAX_MS = 3000;

const MEDIA_UPLOAD_STATES: readonly MediaUploadState[] = [
  "active",
  "finishing",
  "completed",
  "failed",
  "aborted",
  "expired",
];

function parseMediaUploadState(value: unknown): MediaUploadState | null {
  return typeof value === "string" && (MEDIA_UPLOAD_STATES as readonly string[]).includes(value)
    ? (value as MediaUploadState)
    : null;
}

function parseMediaUploadStatus(raw: unknown): MediaUploadStatus | null {
  if (!isRecord(raw)) return null;
  const uploadId = raw.uploadId;
  const state = parseMediaUploadState(raw.state);
  const offset = raw.offset;
  const length = raw.length;
  const chunkSize = raw.chunkSize;
  const expiresAt = raw.expiresAt;
  if (
    !isString(uploadId) ||
    !MEDIA_UPLOAD_ID_PATTERN.test(uploadId) ||
    state === null ||
    !isNonNegativeInteger(offset) ||
    !isPositiveInteger(length) ||
    offset > length ||
    !isPositiveInteger(chunkSize) ||
    chunkSize > MEDIA_UPLOAD_MAX_CHUNK_SIZE ||
    !isString(expiresAt) ||
    expiresAt.trim() === ""
  ) {
    return null;
  }
  const rawAssetId = raw.assetId;
  if (rawAssetId !== undefined && !isString(rawAssetId)) return null;
  const rawError = raw.error;
  if (rawError !== undefined && !isString(rawError)) return null;
  const status: MediaUploadStatus = {
    uploadId,
    state,
    offset,
    length,
    chunkSize,
    expiresAt,
  };
  if (rawAssetId !== undefined) status.assetId = rawAssetId;
  if (rawError !== undefined) status.error = rawError;
  return status;
}

function validateMediaUploadProgress(
  status: MediaUploadStatus,
  uploadId: string,
  length: number,
  chunkSize: number,
): void {
  if (status.uploadId !== uploadId || status.length !== length || status.chunkSize !== chunkSize) {
    throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
  }
}

function parseRetryAfterHeader(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function uploadAuthHeaders(token: string): Record<string, string> {
  return { Accept: "application/json", Authorization: `Upload ${token}` };
}

interface UploadXhrRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: XMLHttpRequestBodyInit | null;
  signal: AbortSignal;
  abortError: () => MediaUploadError;
  onProgress?: (loaded: number, total: number) => void;
}

interface UploadXhrResponse {
  status: number;
  responseText: string;
  retryAfterSeconds: number | null;
}

function sendUploadXhr(request: UploadXhrRequest): Promise<UploadXhrResponse> {
  return new Promise((resolve, reject) => {
    if (request.signal.aborted) {
      reject(request.abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = (): void => {
      request.signal.removeEventListener("abort", onAbort);
    };
    const finishResolve = (response: UploadXhrResponse): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(response);
    };
    const finishReject = (error: MediaUploadError): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onAbort = (): void => {
      try {
        xhr.abort();
      } catch {
        // Best-effort abort; the signal error still settles the request.
      }
      finishReject(request.abortError());
    };
    xhr.open(request.method, request.url);
    for (const [name, value] of Object.entries(request.headers)) {
      xhr.setRequestHeader(name, value);
    }
    if (request.onProgress) {
      const onProgress = request.onProgress;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress(event.loaded, event.total);
        }
      };
    }
    xhr.onload = () => {
      finishResolve({
        status: xhr.status,
        responseText: xhr.responseText,
        retryAfterSeconds: parseRetryAfterHeader(xhr.getResponseHeader("Retry-After")),
      });
    };
    xhr.onerror = () => {
      finishReject(new MediaUploadError(0, "network_error", { kind: "network" }));
    };
    xhr.ontimeout = () => {
      finishReject(new MediaUploadError(0, "timeout", { kind: "timeout", timedOut: true }));
    };
    xhr.onabort = () => {
      finishReject(request.abortError());
    };
    request.signal.addEventListener("abort", onAbort, { once: true });
    try {
      xhr.send(request.body);
    } catch {
      finishReject(new MediaUploadError(0, "network_error", { kind: "network" }));
    }
  });
}

function uploadResponseError(response: UploadXhrResponse): MediaUploadError {
  let code = `request_failed_${response.status}`;
  let offset: number | null = null;
  let state: MediaUploadState | null = null;
  try {
    const parsed: unknown = JSON.parse(response.responseText);
    if (isRecord(parsed)) {
      if (isString(parsed.error) && parsed.error.trim() !== "") {
        const token = parsed.error.trim().split(/[\s:]/, 1)[0];
        if (token !== undefined && token !== "") code = token;
      }
      if (isNonNegativeInteger(parsed.offset)) offset = parsed.offset;
      state = parseMediaUploadState(parsed.state);
    }
  } catch {
    // Non-JSON responses keep the status-derived code.
  }
  return new MediaUploadError(response.status, code, {
    kind: "http",
    retryAfterSeconds: response.retryAfterSeconds,
    offset,
    state,
  });
}

function ensureUploadSuccess(response: UploadXhrResponse): unknown {
  if (response.status < 200 || response.status >= 300) {
    throw uploadResponseError(response);
  }
  if (response.status === 204 || response.responseText.trim() === "") return null;
  try {
    return JSON.parse(response.responseText) as unknown;
  } catch {
    throw new MediaUploadError(response.status, "invalid_response", {
      kind: "invalid_response",
    });
  }
}

function parseUploadStatusResponse(
  response: UploadXhrResponse,
  expected?: { uploadId: string; length: number; chunkSize: number },
): { status: MediaUploadStatus; retryAfterSeconds: number | null } {
  const payload = ensureUploadSuccess(response);
  const status = parseMediaUploadStatus(payload);
  if (status === null) {
    throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
  }
  if (expected) {
    validateMediaUploadProgress(status, expected.uploadId, expected.length, expected.chunkSize);
  }
  return { status, retryAfterSeconds: response.retryAfterSeconds };
}

function isRetryableUploadError(error: unknown): error is MediaUploadError {
  if (!(error instanceof MediaUploadError)) return false;
  if (error.kind === "network") return true;
  if (error.kind !== "http") return false;
  return error.status === 429 || error.status === 503 || error.status === 507;
}

function uploadRetryDelayMs(error: MediaUploadError, attempt: number): number {
  if (error.retryAfterSeconds !== null && error.retryAfterSeconds > 0) {
    return error.retryAfterSeconds * 1000;
  }
  const shift = Math.max(0, Math.min(attempt - 1, 4));
  return Math.min(MEDIA_UPLOAD_RETRY_MAX_MS, MEDIA_UPLOAD_RETRY_BASE_MS * 2 ** shift);
}

function waitForUploadDelay(
  ms: number,
  signal: AbortSignal,
  abortError: () => MediaUploadError,
): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(abortError());
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function withUploadRetries<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
  abortError: () => MediaUploadError,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isRetryableUploadError(error) || attempt >= MEDIA_UPLOAD_MAX_ATTEMPTS) {
        throw error;
      }
      await waitForUploadDelay(uploadRetryDelayMs(error, attempt), signal, abortError);
    }
  }
}

async function sha256Hex(
  buffer: ArrayBuffer,
  signal: AbortSignal,
  abortError: () => MediaUploadError,
): Promise<string> {
  if (signal.aborted) throw abortError();
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new MediaUploadError(0, "crypto_unavailable", { kind: "crypto_unavailable" });
  }
  const digest = await subtle.digest("SHA-256", buffer);
  if (signal.aborted) throw abortError();
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function uploadStatusFailure(status: MediaUploadStatus): MediaUploadError {
  let code = (status.error ?? "").trim();
  if (code === "") {
    switch (status.state) {
      case "aborted":
        code = "upload_aborted";
        break;
      case "expired":
        code = "upload_expired";
        break;
      case "failed":
        code = "media_upload_failed";
        break;
      default:
        code = "upload_terminal";
        break;
    }
  }
  const token = code.split(/[\s:]/, 1)[0] ?? code;
  return new MediaUploadError(status.state === "expired" ? 409 : 422, token, {
    kind: "http",
    state: status.state,
  });
}

async function fetchUploadStatus(params: {
  base: string;
  token: string;
  uploadId: string;
  length: number;
  chunkSize: number;
  signal: AbortSignal;
  abortError: () => MediaUploadError;
}): Promise<{ status: MediaUploadStatus; retryAfterSeconds: number | null }> {
  const response = await sendUploadXhr({
    method: "GET",
    url: `${params.base}/${params.uploadId}`,
    headers: uploadAuthHeaders(params.token),
    body: null,
    signal: params.signal,
    abortError: params.abortError,
  });
  return parseUploadStatusResponse(response, {
    uploadId: params.uploadId,
    length: params.length,
    chunkSize: params.chunkSize,
  });
}

async function completeUpload(params: {
  base: string;
  token: string;
  uploadId: string;
  length: number;
  chunkSize: number;
  signal: AbortSignal;
  abortError: () => MediaUploadError;
}): Promise<{ status: MediaUploadStatus; retryAfterSeconds: number | null }> {
  return withUploadRetries(
    async () => {
      const response = await sendUploadXhr({
        method: "POST",
        url: `${params.base}/${params.uploadId}/complete`,
        headers: uploadAuthHeaders(params.token),
        body: null,
        signal: params.signal,
        abortError: params.abortError,
      });
      return parseUploadStatusResponse(response, {
        uploadId: params.uploadId,
        length: params.length,
        chunkSize: params.chunkSize,
      });
    },
    params.signal,
    params.abortError,
  );
}

async function putUploadChunk(params: {
  base: string;
  token: string;
  uploadId: string;
  offset: number;
  length: number;
  chunkSize: number;
  data: ArrayBuffer;
  hash: string;
  signal: AbortSignal;
  abortError: () => MediaUploadError;
  onProgress?: (loaded: number, total: number) => void;
}): Promise<{ status: MediaUploadStatus; retryAfterSeconds: number | null }> {
  const expected = {
    uploadId: params.uploadId,
    length: params.length,
    chunkSize: params.chunkSize,
  };
  for (let attempt = 1; ; attempt += 1) {
    if (params.signal.aborted) throw params.abortError();
    let caught: MediaUploadError | null = null;
    try {
      const response = await sendUploadXhr({
        method: "PUT",
        url: `${params.base}/${params.uploadId}/chunks/${params.offset}`,
        headers: {
          ...uploadAuthHeaders(params.token),
          "Content-Type": "application/octet-stream",
          "Upload-Chunk-SHA256": params.hash,
        },
        body: params.data,
        signal: params.signal,
        abortError: params.abortError,
        ...(params.onProgress ? { onProgress: params.onProgress } : {}),
      });
      if (response.status >= 200 && response.status < 300) {
        return parseUploadStatusResponse(response, expected);
      }
      throw uploadResponseError(response);
    } catch (error) {
      if (!(error instanceof MediaUploadError)) throw error;
      if (error.kind === "aborted" || error.kind === "timeout") throw error;
      const recoverableMismatch =
        error.kind === "http" && error.status === 409 && error.code === "offset_mismatch";
      if (!isRetryableUploadError(error) && !recoverableMismatch) throw error;
      caught = error;
    }
    if (attempt >= MEDIA_UPLOAD_MAX_ATTEMPTS) throw caught;
    await waitForUploadDelay(uploadRetryDelayMs(caught, attempt), params.signal, params.abortError);
    let current: { status: MediaUploadStatus; retryAfterSeconds: number | null };
    try {
      current = await fetchUploadStatus({
        base: params.base,
        token: params.token,
        uploadId: params.uploadId,
        length: params.length,
        chunkSize: params.chunkSize,
        signal: params.signal,
        abortError: params.abortError,
      });
    } catch (statusError) {
      if (isRetryableUploadError(statusError)) continue;
      throw statusError;
    }
    if (current.status.state !== "active") return current;
    if (current.status.offset > params.offset) return current;
    if (current.status.offset < params.offset) {
      if (caught.code === "offset_mismatch") throw caught;
      throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
    }
    if (caught.code === "offset_mismatch") throw caught;
    // Offset is unchanged; retry the same idempotent chunk request.
  }
}

async function pollUploadCompletion(params: {
  base: string;
  token: string;
  uploadId: string;
  length: number;
  chunkSize: number;
  signal: AbortSignal;
  abortError: () => MediaUploadError;
  initialRetryAfterSeconds: number | null;
}): Promise<MediaUploadStatus> {
  let backoff = MEDIA_UPLOAD_POLL_INITIAL_MS;
  let delayMs: number;
  if (params.initialRetryAfterSeconds !== null && params.initialRetryAfterSeconds > 0) {
    delayMs = params.initialRetryAfterSeconds * 1000;
  } else {
    delayMs = MEDIA_UPLOAD_POLL_INITIAL_MS;
    backoff = MEDIA_UPLOAD_POLL_INITIAL_MS * 2;
  }
  for (;;) {
    await waitForUploadDelay(delayMs, params.signal, params.abortError);
    let result: { status: MediaUploadStatus; retryAfterSeconds: number | null };
    try {
      result = await fetchUploadStatus({
        base: params.base,
        token: params.token,
        uploadId: params.uploadId,
        length: params.length,
        chunkSize: params.chunkSize,
        signal: params.signal,
        abortError: params.abortError,
      });
    } catch (error) {
      if (!(error instanceof MediaUploadError)) throw error;
      if (error.kind === "aborted" || error.kind === "timeout") throw error;
      if (!isRetryableUploadError(error)) throw error;
      delayMs =
        error.retryAfterSeconds !== null && error.retryAfterSeconds > 0
          ? error.retryAfterSeconds * 1000
          : MEDIA_UPLOAD_POLL_INITIAL_MS;
      backoff = MEDIA_UPLOAD_POLL_MAX_MS;
      continue;
    }
    const status = result.status;
    switch (status.state) {
      case "completed":
        return status;
      case "failed":
      case "aborted":
      case "expired":
        throw uploadStatusFailure(status);
      case "finishing": {
        if (result.retryAfterSeconds !== null && result.retryAfterSeconds > 0) {
          delayMs = result.retryAfterSeconds * 1000;
        } else {
          delayMs = backoff;
          backoff = Math.min(backoff * 2, MEDIA_UPLOAD_POLL_MAX_MS);
        }
        continue;
      }
      case "active":
        throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
    }
  }
}

async function cleanupUploadSession(base: string, uploadId: string, token: string): Promise<void> {
  if (!MEDIA_UPLOAD_ID_PATTERN.test(uploadId)) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    await sendUploadXhr({
      method: "DELETE",
      url: `${base}/${uploadId}`,
      headers: uploadAuthHeaders(token),
      body: null,
      signal: controller.signal,
      abortError: () =>
        new MediaUploadError(0, "upload_aborted", { kind: "aborted", aborted: true }),
    });
  } catch {
    // Cleanup is best-effort; the server expires abandoned sessions.
  } finally {
    clearTimeout(timer);
  }
}

function cleanupUploadSessionOnUnload(base: string, uploadId: string, token: string): void {
  if (!MEDIA_UPLOAD_ID_PATTERN.test(uploadId)) return;
  try {
    void fetch(`${base}/${uploadId}`, {
      method: "DELETE",
      headers: uploadAuthHeaders(token),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Cleanup is best-effort; the server expires abandoned sessions.
  }
}

export interface CapabilityUploadOptions {
  file: File;
  capability: UploadCapability;
  visibility: MediaVisibility;
  kind?: MediaKind | undefined;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  onProgress?: ((percent: number) => void) | undefined;
}

/**
 * Uploads one file through the media service's offset-addressed chunk
 * protocol. Capability callers use the capability JTI as their idempotency
 * binding, hash each server-sized chunk with WebCrypto SHA-256, resume from
 * GET status after retryable failures, poll async completion with bounded
 * backoff/Retry-After, and best-effort DELETE active sessions on abort/error.
 */
export async function uploadCapabilityFile(
  options: CapabilityUploadOptions,
): Promise<MediaUploadResult> {
  const { file, capability, visibility, kind, timeoutMs, signal, onProgress } = options;
  if (file.size <= 0) {
    throw new MediaUploadError(400, "validation_error", { kind: "http" });
  }
  if (!isPositiveInteger(timeoutMs)) {
    throw new MediaUploadError(400, "invalid_request_body", { kind: "http" });
  }
  if (signal?.aborted) {
    throw new MediaUploadError(0, "upload_aborted", { kind: "aborted", aborted: true });
  }
  const base = capability.uploadUrl.replace(/\/+$/, "");
  if (!base.startsWith("/")) {
    throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
  }
  const controller = new AbortController();
  let timedOut = false;
  const abortError = (): MediaUploadError =>
    timedOut
      ? new MediaUploadError(0, "timeout", { kind: "timeout", timedOut: true })
      : new MediaUploadError(0, "upload_aborted", { kind: "aborted", aborted: true });
  const onCallerAbort = (): void => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  let uploadId: string | null = null;
  let lastState: MediaUploadState | null = null;
  let terminal = false;
  let cleanupStarted = false;
  let length = file.size;
  let chunkSize = 0;
  const onPageHide = (): void => {
    if (uploadId === null || terminal || lastState !== "active" || cleanupStarted) return;
    cleanupStarted = true;
    cleanupUploadSessionOnUnload(base, uploadId, capability.token);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener("pagehide", onPageHide);
  }
  try {
    const createBody: Record<string, unknown> = {
      length,
      filename: file.name,
      visibility,
    };
    if (kind !== undefined) createBody.kind = kind;
    const createResult = await withUploadRetries(
      async () => {
        const response = await sendUploadXhr({
          method: "POST",
          url: base,
          headers: {
            ...uploadAuthHeaders(capability.token),
            "Content-Type": "application/json",
          },
          body: JSON.stringify(createBody),
          signal: controller.signal,
          abortError,
        });
        return parseUploadStatusResponse(response);
      },
      controller.signal,
      abortError,
    );
    let status = createResult.status;
    if (status.length !== length) {
      throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
    }
    uploadId = status.uploadId;
    chunkSize = status.chunkSize;
    lastState = status.state;
    if (status.state === "active") {
      onProgress?.(Math.round((status.offset / length) * 100));
      while (status.state === "active" && status.offset < length) {
        if (controller.signal.aborted) throw abortError();
        const offset = status.offset;
        const chunkLength = Math.min(chunkSize, length - offset);
        const buffer = await file.slice(offset, offset + chunkLength).arrayBuffer();
        if (controller.signal.aborted) throw abortError();
        const hash = await sha256Hex(buffer, controller.signal, abortError);
        const chunkResult = await putUploadChunk({
          base,
          token: capability.token,
          uploadId,
          offset,
          length,
          chunkSize,
          data: buffer,
          hash,
          signal: controller.signal,
          abortError,
          ...(onProgress
            ? {
                onProgress: (loaded: number) => {
                  const percent = Math.min(
                    100,
                    Math.round(((offset + Math.min(loaded, chunkLength)) / length) * 100),
                  );
                  onProgress(percent);
                },
              }
            : {}),
        });
        status = chunkResult.status;
        validateMediaUploadProgress(status, uploadId, length, chunkSize);
        lastState = status.state;
        if (status.state === "active" && status.offset <= offset) {
          throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
        }
        onProgress?.(Math.round((Math.min(status.offset, length) / length) * 100));
      }
      if (status.state === "active") {
        if (status.offset !== length) {
          throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
        }
        const completeResult = await completeUpload({
          base,
          token: capability.token,
          uploadId,
          length,
          chunkSize,
          signal: controller.signal,
          abortError,
        });
        status = completeResult.status;
        validateMediaUploadProgress(status, uploadId, length, chunkSize);
        lastState = status.state;
        if (status.state === "finishing") {
          status = await pollUploadCompletion({
            base,
            token: capability.token,
            uploadId,
            length,
            chunkSize,
            signal: controller.signal,
            abortError,
            initialRetryAfterSeconds: completeResult.retryAfterSeconds,
          });
          lastState = status.state;
        }
      }
    } else if (status.state === "finishing") {
      status = await pollUploadCompletion({
        base,
        token: capability.token,
        uploadId,
        length,
        chunkSize,
        signal: controller.signal,
        abortError,
        initialRetryAfterSeconds: null,
      });
      lastState = status.state;
    }
    if (status.state === "failed" || status.state === "aborted" || status.state === "expired") {
      terminal = true;
      throw uploadStatusFailure(status);
    }
    if (
      status.state !== "completed" ||
      status.assetId === undefined ||
      !MEDIA_ID_PATTERN.test(status.assetId)
    ) {
      throw new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
    }
    terminal = true;
    onProgress?.(100);
    return { uploadId, assetId: status.assetId };
  } catch (error) {
    const uploadError =
      error instanceof MediaUploadError
        ? error
        : new MediaUploadError(0, "invalid_response", { kind: "invalid_response" });
    if (uploadId !== null && !terminal && lastState === "active" && !cleanupStarted) {
      cleanupStarted = true;
      await cleanupUploadSession(base, uploadId, capability.token);
    }
    throw uploadError;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
    if (typeof window !== "undefined") {
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener("pagehide", onPageHide);
    }
  }
}

function assertFinalizeSuccess(payload: unknown): void {
  if (!isRecord(payload)) invalid();
  if (payload.success === false) {
    throw new ApiError(200, parsePayloadError(payload) ?? "finalize_failed");
  }
  if (payload.success !== true || !isString(payload.key) || payload.key === "") invalid();
}

export async function finalizeLibraryUpload(
  assetId: string,
  visibility: MediaVisibility,
  tagIds: string[],
  signal?: AbortSignal,
): Promise<void> {
  const payload = await apiRequest("/api/admin/media/finalize", {
    method: "POST",
    body: { assetId, target: "library", visibility, tagIds },
    signal,
    timeoutMs: 60_000,
  });
  assertFinalizeSuccess(payload);
}

export async function finalizePickerUpload(
  assetId: string,
  target: "home" | "admin",
  tagIds: string[],
  signal?: AbortSignal,
): Promise<void> {
  const payload = await apiRequest("/api/admin/media/finalize", {
    method: "POST",
    body: { assetId, target, tagIds },
    signal,
    timeoutMs: 60_000,
  });
  assertFinalizeSuccess(payload);
}

export type BackgroundUploadErrorKind = "http" | "network" | "timeout" | "missing_asset";

export class BackgroundUploadError extends Error {
  readonly kind: BackgroundUploadErrorKind;
  readonly status: number;
  readonly code: string | null;

  constructor(
    kind: BackgroundUploadErrorKind,
    message: string,
    status = 0,
    code: string | null = null,
  ) {
    super(message);
    this.name = "BackgroundUploadError";
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export interface BackgroundUploadOptions {
  target: "home" | "admin";
  file: File;
  timeoutMs: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/**
 * Streaming background upload using XMLHttpRequest for progress. The sole
 * upload I/O lives in this feature API module; components never open XHR.
 */
export function uploadBackgroundFile(
  options: BackgroundUploadOptions,
): Promise<{ assetId: string }> {
  const { target, file, timeoutMs, onProgress, signal } = options;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = (): void => {
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onAbort = (): void => {
      try {
        xhr.abort();
      } catch {
        // Best-effort abort.
      }
      finish(() => reject(new BackgroundUploadError("network", "Upload aborted.")));
    };
    if (signal?.aborted) {
      reject(new BackgroundUploadError("network", "Upload aborted."));
      return;
    }
    xhr.open(
      "POST",
      `/api/admin/media/upload?target=${target}&filename=${encodeURIComponent(file.name)}`,
    );
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.timeout = timeoutMs;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let assetId: string | null = null;
        try {
          const parsed: unknown = JSON.parse(xhr.responseText);
          if (
            isRecord(parsed) &&
            isString(parsed.assetId) &&
            MEDIA_ID_PATTERN.test(parsed.assetId)
          ) {
            assetId = parsed.assetId;
          }
        } catch {
          assetId = null;
        }
        if (assetId === null) {
          finish(() =>
            reject(
              new BackgroundUploadError(
                "missing_asset",
                "The media service did not return the created asset.",
                xhr.status,
              ),
            ),
          );
          return;
        }
        finish(() => resolve({ assetId }));
        return;
      }
      let code: string | null = null;
      try {
        const parsed: unknown = JSON.parse(xhr.responseText);
        code = parsePayloadError(parsed);
      } catch {
        code = null;
      }
      finish(() =>
        reject(
          new BackgroundUploadError(
            "http",
            code ?? `Upload failed (${xhr.status})`,
            xhr.status,
            code,
          ),
        ),
      );
    };
    xhr.onerror = () => {
      finish(() => reject(new BackgroundUploadError("network", "Network error while uploading.")));
    };
    xhr.ontimeout = () => {
      finish(() =>
        reject(
          new BackgroundUploadError(
            "timeout",
            `Upload exceeded the server-enforced limit of ${formatUploadTimeout(timeoutMs)}. Larger transfers are unsupported. The upload may have completed; refresh to check.`,
          ),
        ),
      );
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    xhr.send(file);
  });
}

export function buildCardView(
  item: MediaLibraryItem,
  manifest: MediaManifest | null,
  scope: MediaUrlScope | null,
  sizes: string,
): MediaLibraryCardView {
  const view: MediaDeliveryView | null =
    manifest && scope
      ? buildMediaDelivery(manifest, {
          fileUrl: (file) => mediaFileUrl(scope, item.mediaId, file),
          sizes,
          alt: item.originalName,
        })
      : null;
  return {
    key: item.key,
    mediaId: item.mediaId,
    originalName: item.originalName,
    kindLabel: manifest ? `${manifest.kind} · ${manifest.mime}` : item.ext,
    badge: mediaDerivativeBadge(view),
    view,
    visibility: item.visibility,
    tags: item.tags,
  };
}
