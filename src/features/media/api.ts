import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiPut, apiRequest } from "@/api/client";

export { ApiError };
import {
  isBoolean,
  isFiniteNumber,
  isNullableNumber,
  isNumberRecord,
  isRecord,
  isString,
} from "@/lib/guards";
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_PAGE_SIZE,
  MEDIA_PICKER_TAG_PAGE_SIZE,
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
  isMediaManifest,
  isMediaManifestBatch,
  MEDIA_ID_PATTERN,
  MEDIA_KINDS,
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
  MediaStats,
  MediaTagQuery,
  UploadCapability,
  UploadCapabilityRequest,
} from "./types";
import { isNonNegativeInteger } from "@/lib/media-manifest";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  mediaFileUrl,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { errorCodeFromBody, formatUploadTimeout } from "./uploadErrors";

const WINDOW_MEDIA_CONTEXT = "web-starter-app";

function isVisibility(value: unknown): value is MediaVisibility {
  return value === "public" || value === "private";
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value > 0;
}

function isKind(value: unknown): value is MediaKind {
  return isString(value) && MEDIA_KINDS.includes(value as MediaKind);
}

function toReferenceTag(value: unknown): MediaReferenceTagView | null {
  if (!isRecord(value) || !isString(value.id) || !isString(value.name)) return null;
  return { id: value.id, name: value.name };
}

function toReferenceTags(value: unknown): MediaReferenceTagView[] {
  if (!Array.isArray(value)) return [];
  const out: MediaReferenceTagView[] = [];
  for (const item of value) {
    const tag = toReferenceTag(item);
    if (tag) out.push(tag);
  }
  return out;
}

function toTagView(value: unknown): MediaTagView | null {
  if (!isRecord(value) || !isString(value.id) || !isString(value.name)) return null;
  const referenceCount = isFiniteNumber(value.referenceCount)
    ? Math.max(0, Math.trunc(value.referenceCount))
    : 0;
  return {
    id: value.id,
    name: value.name,
    referenceCount,
    namespace: isString(value.namespace) ? value.namespace : WINDOW_MEDIA_CONTEXT,
    createdAt: isString(value.createdAt) ? value.createdAt : "",
    updatedAt: isString(value.updatedAt) ? value.updatedAt : "",
  };
}

function toTagPage(raw: unknown, fallbackLimit = MEDIA_TAG_PAGE_SIZE): MediaTagPageView | null {
  if (!isRecord(raw)) return null;
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: MediaTagView[] = [];
  for (const value of rawItems) {
    const tag = toTagView(value);
    if (tag) items.push(tag);
  }
  const total = isFiniteNumber(raw.total) ? Math.max(0, Math.trunc(raw.total)) : items.length;
  const limit = isFiniteNumber(raw.limit) && raw.limit > 0 ? Math.trunc(raw.limit) : fallbackLimit;
  const offset = isFiniteNumber(raw.offset) && raw.offset >= 0 ? Math.trunc(raw.offset) : 0;
  return { items, total, limit, offset };
}

function toPickerTagOption(value: unknown): MediaPickerTagOption | null {
  if (!isRecord(value) || !isString(value.id) || !isString(value.name)) return null;
  const referenceCount = isFiniteNumber(value.referenceCount)
    ? Math.max(0, Math.trunc(value.referenceCount))
    : 0;
  return { id: value.id, name: value.name, referenceCount };
}

function toPickerTagPage(raw: unknown): MediaPickerTagPage | null {
  if (!isRecord(raw)) return null;
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: MediaPickerTagOption[] = [];
  for (const value of rawItems) {
    const option = toPickerTagOption(value);
    if (option) items.push(option);
  }
  const total = isFiniteNumber(raw.total) ? Math.max(0, Math.trunc(raw.total)) : items.length;
  const limit =
    isFiniteNumber(raw.limit) && raw.limit > 0 ? Math.trunc(raw.limit) : MEDIA_PICKER_TAG_PAGE_SIZE;
  const offset = isFiniteNumber(raw.offset) && raw.offset >= 0 ? Math.trunc(raw.offset) : 0;
  return { items, total, limit, offset };
}

function toPickerBrowseItem(value: unknown): MediaPickerBrowseItem | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.key) ||
    !isString(value.assetId) ||
    !MEDIA_ID_PATTERN.test(value.assetId) ||
    !isString(value.originalName) ||
    !isKind(value.kind) ||
    !isVisibility(value.visibility)
  ) {
    return null;
  }
  return {
    key: value.key,
    assetId: value.assetId,
    originalName: value.originalName,
    kind: value.kind,
    visibility: value.visibility,
    tags: toReferenceTags(value.tags),
  };
}

function toPickerBrowseResult(raw: unknown): MediaPickerBrowseResult | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: MediaPickerBrowseItem[] = [];
  for (const value of raw.items) {
    const item = toPickerBrowseItem(value);
    if (item) items.push(item);
  }
  const total = isFiniteNumber(raw.total) ? Math.max(0, Math.trunc(raw.total)) : items.length;
  const limit =
    isFiniteNumber(raw.limit) && raw.limit > 0 ? Math.trunc(raw.limit) : MEDIA_PICKER_PAGE_SIZE;
  const offset = isFiniteNumber(raw.offset) && raw.offset >= 0 ? Math.trunc(raw.offset) : 0;
  return { items, total, limit, offset };
}

function toBrowsePreload(
  raw: unknown,
  unavailableFlag?: unknown,
): MediaPickerPreload<MediaPickerBrowseResult> {
  if (raw === null || raw === undefined) {
    return { data: null, unavailable: unavailableFlag === true };
  }
  if (isRecord(raw) && ("data" in raw || "unavailable" in raw)) {
    const data =
      raw.data === null || raw.data === undefined ? null : toPickerBrowseResult(raw.data);
    return {
      data,
      unavailable: isBoolean(raw.unavailable) ? raw.unavailable : unavailableFlag === true,
    };
  }
  return { data: toPickerBrowseResult(raw), unavailable: unavailableFlag === true };
}

function toTagsPreload(
  raw: unknown,
  unavailableFlag?: unknown,
): MediaPickerPreload<MediaPickerTagPage> {
  if (raw === null || raw === undefined) {
    return { data: null, unavailable: unavailableFlag === true };
  }
  if (isRecord(raw) && ("data" in raw || "unavailable" in raw)) {
    const data = raw.data === null || raw.data === undefined ? null : toPickerTagPage(raw.data);
    return {
      data,
      unavailable: isBoolean(raw.unavailable) ? raw.unavailable : unavailableFlag === true,
    };
  }
  return { data: toPickerTagPage(raw), unavailable: unavailableFlag === true };
}

function isSettingDefinition(value: unknown): value is MediaSettingDefinition {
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

function normalizeMediaSettings(raw: unknown): MediaSettings | null {
  if (!isRecord(raw)) return null;
  let candidate: Record<string, unknown> = raw;
  if (isRecord(raw.mediaSettings)) candidate = raw.mediaSettings;
  const settingsRecord = candidate.settings;
  const definitions = candidate.definitions;
  const variants = candidate.variants;
  if (!isNumberRecord(settingsRecord)) return null;
  if (!Array.isArray(definitions)) return null;
  const defs: MediaSettingDefinition[] = [];
  for (const definition of definitions) {
    if (!isSettingDefinition(definition)) return null;
    defs.push({
      key: definition.key,
      label: definition.label,
      default: definition.default,
      min: definition.min,
      max: definition.max,
      ...(definition.unit === undefined ? {} : { unit: definition.unit }),
    });
  }
  const variantList: Array<{ name: string; width: number }> = [];
  if (Array.isArray(variants)) {
    for (const variant of variants) {
      if (!isRecord(variant) || !isString(variant.name) || !isFiniteNumber(variant.width)) {
        return null;
      }
      variantList.push({ name: variant.name, width: variant.width });
    }
  }
  return { settings: settingsRecord, definitions: defs, variants: variantList };
}

function normalizeStats(raw: unknown): MediaStats | null {
  if (!isRecord(raw)) return null;
  const storage = raw.storage;
  const counters = raw.counters;
  const maintenance = raw.maintenance;
  if (
    !isFiniteNumber(raw.uptimeSeconds) ||
    !isRecord(counters) ||
    !isFiniteNumber(counters.requests) ||
    !isFiniteNumber(counters.rateLimited) ||
    !isFiniteNumber(counters.overloaded) ||
    !isFiniteNumber(counters.uploadsCompleted) ||
    !isFiniteNumber(counters.transforms) ||
    !isRecord(storage) ||
    !isFiniteNumber(storage.bytes) ||
    !isFiniteNumber(storage.media) ||
    !isFiniteNumber(storage.assets) ||
    !isRecord(storage.derivatives) ||
    !isNonNegativeInteger(storage.derivatives.pending) ||
    !isNonNegativeInteger(storage.derivatives.running) ||
    !isNonNegativeInteger(storage.derivatives.ready) ||
    !isNonNegativeInteger(storage.derivatives.failed) ||
    !isNonNegativeInteger(storage.derivatives.bytes) ||
    !isNumberRecord(raw.settings) ||
    !isRecord(maintenance) ||
    !(maintenance.lastRunAt === null || isString(maintenance.lastRunAt)) ||
    !(maintenance.lastSuccessAt === null || isString(maintenance.lastSuccessAt)) ||
    !(maintenance.lastError === undefined || isString(maintenance.lastError)) ||
    !isFiniteNumber(maintenance.runs) ||
    !isFiniteNumber(maintenance.failures) ||
    !isFiniteNumber(maintenance.missingFiles) ||
    !isFiniteNumber(raw.pendingFileDeletions) ||
    !isFiniteNumber(raw.references) ||
    !isFiniteNumber(raw.missingFiles)
  ) {
    return null;
  }
  return {
    uptimeSeconds: raw.uptimeSeconds,
    counters: {
      requests: counters.requests,
      rateLimited: counters.rateLimited,
      overloaded: counters.overloaded,
      uploadsCompleted: counters.uploadsCompleted,
      transforms: counters.transforms,
    },
    storage: {
      bytes: storage.bytes,
      media: storage.media,
      assets: storage.assets,
      derivatives: {
        pending: storage.derivatives.pending,
        running: storage.derivatives.running,
        ready: storage.derivatives.ready,
        failed: storage.derivatives.failed,
        bytes: storage.derivatives.bytes,
      },
    },
    settings: raw.settings,
    maintenance: {
      lastRunAt: maintenance.lastRunAt,
      lastSuccessAt: maintenance.lastSuccessAt,
      ...(maintenance.lastError === undefined ? {} : { lastError: maintenance.lastError }),
      runs: maintenance.runs,
      failures: maintenance.failures,
      missingFiles: maintenance.missingFiles,
    },
    pendingFileDeletions: raw.pendingFileDeletions,
    references: raw.references,
    missingFiles: raw.missingFiles,
  };
}

function normalizeBackgroundRef(raw: unknown): MediaBackgroundRef | null {
  if (!isRecord(raw)) return null;
  const refRecord = isRecord(raw.ref) ? raw.ref : null;
  const assetRecord = isRecord(raw.asset) ? raw.asset : null;
  const mediaId = isString(raw.mediaId)
    ? raw.mediaId
    : refRecord && isString(refRecord.assetId)
      ? refRecord.assetId
      : assetRecord && isString(assetRecord.id)
        ? assetRecord.id
        : null;
  const manifestValue = raw.manifest ?? assetRecord?.manifest;
  if (mediaId === null || !MEDIA_ID_PATTERN.test(mediaId) || !isMediaManifest(manifestValue)) {
    return null;
  }
  const capability = isString(raw.capability)
    ? raw.capability
    : isRecord(raw.urlScope) && isString(raw.urlScope.capability)
      ? raw.urlScope.capability
      : null;
  return {
    mediaId,
    manifest: manifestValue,
    ...(capability === null ? {} : { capability }),
  };
}

function pickFromRecord(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    if (key in record && record[key] !== undefined) return record[key];
  }
  return undefined;
}

function normalizeAdminMediaPage(raw: unknown): AdminMediaPageData | null {
  if (!isRecord(raw)) return null;
  const record = raw;
  const uploadTimeoutMs = record.uploadTimeoutMs;
  if (!isPositiveInteger(uploadTimeoutMs)) return null;
  const backgrounds = isRecord(record.backgrounds) ? record.backgrounds : null;
  const picker = isRecord(record.picker) ? record.picker : null;
  const homeBackgroundRaw =
    pickFromRecord(record, ["homeBackground", "homeBackgroundRef", "home"]) ?? backgrounds?.home;

  const mediaSettingsRaw = record.mediaSettings ?? record.settings;
  let mediaSettings = normalizeMediaSettings(
    mediaSettingsRaw === undefined ? null : mediaSettingsRaw,
  );
  if (!mediaSettings && isNumberRecord(record.settings) && Array.isArray(record.definitions)) {
    mediaSettings = normalizeMediaSettings({
      settings: record.settings,
      definitions: record.definitions,
      variants: record.variants ?? [],
    });
  }

  const homePickerRaw =
    pickFromRecord(record, ["homePicker", "homeBrowse", "homePickerPreload"]) ??
    picker?.home ??
    picker?.homeBrowse;
  const adminPickerRaw =
    pickFromRecord(record, ["adminPicker", "adminBrowse", "adminPickerPreload"]) ??
    picker?.admin ??
    picker?.adminBrowse;
  const tagsRaw =
    pickFromRecord(record, ["pickerTags", "pickerTagsPreload", "pickerTagPage"]) ??
    picker?.tags ??
    picker?.pickerTags;

  return {
    homeBackground: normalizeBackgroundRef(homeBackgroundRaw),
    homePicker: toBrowsePreload(homePickerRaw, record.homePickerUnavailable),
    adminPicker: toBrowsePreload(adminPickerRaw, record.adminPickerUnavailable),
    pickerTags: toTagsPreload(tagsRaw, record.pickerTagsUnavailable ?? record.tagsUnavailable),
    mediaSettings,
    stats: normalizeStats(record.stats),
    uploadTimeoutMs,
  };
}

function toLibraryItem(value: unknown): MediaLibraryItem | null {
  if (!isRecord(value)) return null;
  if (
    !isString(value.key) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isString(value.originalName) ||
    !isKind(value.kind) ||
    !isVisibility(value.visibility)
  ) {
    return null;
  }
  return {
    key: value.key,
    mediaId: value.mediaId,
    originalName: value.originalName,
    ext: isString(value.ext) ? value.ext : "",
    mime: isString(value.mime) ? value.mime : "",
    kind: value.kind,
    visibility: value.visibility,
    tags: toReferenceTags(value.tags),
    width: isNullableNumber(value.width) ? value.width : null,
    height: isNullableNumber(value.height) ? value.height : null,
    createdAt: isString(value.createdAt) ? value.createdAt : "",
  };
}

function collectManifests(raw: unknown): Record<string, MediaManifest> {
  const out: Record<string, MediaManifest> = {};
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isMediaManifest(item)) out[item.assetId] = item;
    }
    return out;
  }
  if (isRecord(raw)) {
    for (const value of Object.values(raw)) {
      if (isMediaManifest(value)) out[value.assetId] = value;
      else if (isRecord(value) && isMediaManifest(value.manifest)) {
        out[value.manifest.assetId] = value.manifest;
      }
    }
  }
  return out;
}

function normalizeAdminMediaLibrary(
  raw: unknown,
  query: MediaLibraryQuery,
  fallbackLimit: number,
): AdminMediaLibraryData | null {
  if (!isRecord(raw)) return null;
  const record = raw;
  const uploadTimeoutMs = record.uploadTimeoutMs;
  if (!isPositiveInteger(uploadTimeoutMs)) return null;
  const pageSource = isRecord(record.page) ? record.page : record;
  const items: MediaLibraryItem[] = [];
  if (Array.isArray(pageSource.items)) {
    for (const item of pageSource.items) {
      const mapped = toLibraryItem(item);
      if (mapped) items.push(mapped);
    }
  }
  const total = isFiniteNumber(pageSource.total)
    ? Math.max(0, Math.trunc(pageSource.total))
    : items.length;
  const limit =
    isFiniteNumber(pageSource.limit) && pageSource.limit > 0
      ? Math.trunc(pageSource.limit)
      : fallbackLimit;
  const offset =
    isFiniteNumber(pageSource.offset) && pageSource.offset >= 0
      ? Math.trunc(pageSource.offset)
      : (query.offset ?? 0);
  const page: MediaLibraryPage = { items, total, limit, offset };

  const manifests = collectManifests(record.manifests);
  // Also collect manifests attached directly to page items when present.
  if (Array.isArray(pageSource.items)) {
    for (const rawItem of pageSource.items) {
      if (isRecord(rawItem) && isMediaManifest(rawItem.manifest)) {
        manifests[rawItem.manifest.assetId] = rawItem.manifest;
      }
    }
  }

  const capability = isString(record.capability)
    ? record.capability
    : isRecord(record.urlScope) && isString(record.urlScope.capability)
      ? record.urlScope.capability
      : isRecord(record.access) && isString(record.access.capability)
        ? record.access.capability
        : null;

  const activeTag = toTagView(record.activeTag ?? null);
  const tagPage = toTagPage(record.tagPage ?? record.tags ?? record.libraryTags ?? null);
  const uploadMaxParallelRaw =
    record.uploadMaxParallel ?? record.maxParallel ?? record.upload_max_parallel;
  const uploadMaxParallel =
    isFiniteNumber(uploadMaxParallelRaw) &&
    Number.isInteger(uploadMaxParallelRaw) &&
    uploadMaxParallelRaw > 0
      ? uploadMaxParallelRaw
      : 3;
  const listError = isString(record.listError)
    ? record.listError
    : isString(record.error) && record.success !== true
      ? record.error
      : null;

  return {
    visibility: isVisibility(record.visibility) ? record.visibility : query.visibility,
    page,
    manifests,
    capability: query.visibility === "public" ? null : capability,
    activeTag,
    tagFilterUnavailable: record.tagFilterUnavailable === true,
    tagPage,
    tagsUnavailable: record.tagsUnavailable === true,
    uploadMaxParallel,
    uploadTimeoutMs,
    listError,
  };
}

function normalizeAssetDetail(raw: unknown, assetId: string): MediaAssetDetailData | null {
  if (!isRecord(raw)) return null;
  const reference = isRecord(raw.reference) ? raw.reference : raw;
  const ref = isRecord(reference.ref) ? reference.ref : null;
  const asset = isRecord(reference.asset)
    ? reference.asset
    : isRecord(raw.asset)
      ? raw.asset
      : null;
  const manifestValue = raw.manifest ?? asset?.manifest;
  if (!isMediaManifest(manifestValue)) return null;
  const visibilityValue = asset?.visibility ?? raw.visibility;
  if (!isVisibility(visibilityValue)) return null;
  const key =
    ref && isString(ref.key) ? ref.key : isString(raw.key) ? raw.key : `library:${assetId}`;
  const tags = toReferenceTags(ref?.tags ?? raw.tags);
  const capability = isString(raw.capability)
    ? raw.capability
    : isRecord(raw.urlScope) && isString(raw.urlScope.capability)
      ? raw.urlScope.capability
      : isRecord(raw.access) && isString(raw.access.capability)
        ? raw.access.capability
        : null;
  return {
    assetId,
    key,
    visibility: visibilityValue,
    tags,
    manifest: manifestValue,
    capability,
  };
}

function appendQuery(path: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function addPickerBrowseQuery(params: URLSearchParams, input: MediaPickerBrowseInput): void {
  params.set("target", input.target);
  if (input.q !== undefined && input.q !== "") params.set("q", input.q);
  if (input.tag !== undefined && input.tag !== "") params.set("tag", input.tag);
  if (input.kinds !== undefined) {
    for (const kind of input.kinds) {
      params.append("kinds", kind);
      params.append("kind", kind);
    }
  }
  params.set("offset", String(input.offset ?? 0));
  params.set("limit", String(input.limit ?? MEDIA_PICKER_PAGE_SIZE));
}

function parseAdminBackground(value: unknown): MediaBackgroundRef | null {
  if (value === null || value === undefined) return null;
  if (
    !isRecord(value) ||
    !isString(value.mediaId) ||
    !MEDIA_ID_PATTERN.test(value.mediaId) ||
    !isMediaManifest(value.manifest) ||
    (value.capability !== undefined && value.capability !== null && !isString(value.capability))
  ) {
    throw new ApiError(200, "invalid_response");
  }
  return {
    mediaId: value.mediaId,
    manifest: value.manifest,
    ...(typeof value.capability === "string" ? { capability: value.capability } : {}),
  };
}

export async function fetchAdminBackground(
  signal?: AbortSignal,
): Promise<MediaBackgroundRef | null> {
  const payload = await apiGet<unknown>("/api/admin/backgrounds", signal);
  if (!isRecord(payload) || !("admin" in payload)) {
    throw new ApiError(200, "invalid_response");
  }
  return parseAdminBackground(payload.admin);
}

export async function fetchAdminMediaPage(signal?: AbortSignal): Promise<AdminMediaPageData> {
  const raw = await apiGet<unknown>("/api/admin/media", signal);
  const page = normalizeAdminMediaPage(raw);
  if (page === null) throw new ApiError(200, "invalid_response");
  return page;
}

export async function fetchAdminMediaLibrary(
  query: MediaLibraryQuery,
  signal?: AbortSignal,
): Promise<AdminMediaLibraryData> {
  const limit = query.limit ?? 24;
  const params = new URLSearchParams();
  params.set("visibility", query.visibility);
  if (query.q !== undefined && query.q !== "") params.set("q", query.q);
  if (query.tag !== undefined && query.tag !== "") params.set("tag", query.tag);
  const offset = query.offset ?? 0;
  if (offset > 0) {
    params.set("offset", String(offset));
    params.set("page", String(Math.floor(offset / limit)));
  }
  params.set("limit", String(limit));
  const raw = await apiGet<unknown>(appendQuery("/api/admin/media/library", params), signal);
  const library = normalizeAdminMediaLibrary(raw, query, limit);
  if (library === null) throw new ApiError(200, "invalid_response");
  return library;
}

export async function fetchAdminMediaAsset(
  assetId: string,
  signal?: AbortSignal,
): Promise<MediaAssetDetailData | null> {
  const raw = await apiGet<unknown>(
    `/api/admin/media/asset/${encodeURIComponent(assetId)}`,
    signal,
  );
  return normalizeAssetDetail(raw, assetId);
}

export async function fetchLibraryTagPage(
  query: MediaTagQuery = {},
  signal?: AbortSignal,
): Promise<MediaTagPageView> {
  const params = new URLSearchParams();
  if (query.q !== undefined && query.q !== "") params.set("q", query.q);
  params.set("limit", String(query.limit ?? MEDIA_TAG_PAGE_SIZE));
  params.set("offset", String(query.offset ?? 0));
  const raw = await apiGet<unknown>(appendQuery("/api/admin/media/library/tags", params), signal);
  return (
    toTagPage(raw) ?? { items: [], total: 0, limit: query.limit ?? MEDIA_TAG_PAGE_SIZE, offset: 0 }
  );
}

export async function createLibraryTag(name: string): Promise<MediaTagView> {
  const raw = await apiPost<unknown>("/api/admin/media/library/tags", { name });
  const tag = toTagView(raw);
  if (!tag) throw new Error("invalid_tag_response");
  return tag;
}

export async function renameLibraryTag(tagId: string, name: string): Promise<MediaTagView> {
  const raw = await apiPatch<unknown>(
    `/api/admin/media/library/tags/${encodeURIComponent(tagId)}`,
    { name },
  );
  const tag = toTagView(raw);
  if (!tag) throw new Error("invalid_tag_response");
  return tag;
}

export async function deleteLibraryTag(tagId: string): Promise<void> {
  await apiDelete<unknown>(`/api/admin/media/library/tags/${encodeURIComponent(tagId)}`);
}

export async function setLibraryItemTags(
  mediaId: string,
  tagIds: string[],
): Promise<MediaReferenceTagView[]> {
  const raw = await apiPut<unknown>(
    `/api/admin/media/library/items/${encodeURIComponent(mediaId)}/tags`,
    { tagIds },
  );
  if (isRecord(raw)) return toReferenceTags(raw.tags);
  return [];
}

export async function deleteLibraryItem(mediaId: string): Promise<void> {
  await apiDelete<unknown>(`/api/admin/media/library/items/${encodeURIComponent(mediaId)}`);
}

export async function clearBackgroundTarget(target: "home" | "admin"): Promise<void> {
  await apiPost<unknown>("/api/admin/media/backgrounds/clear", { target });
}

export async function saveMediaSettings(patch: Record<string, number>): Promise<void> {
  await apiPatch<unknown>("/api/admin/media/settings", patch);
}

export async function browseMediaPicker(
  input: MediaPickerBrowseInput,
): Promise<MediaPickerBrowseResult> {
  const params = new URLSearchParams();
  addPickerBrowseQuery(params, input);
  const raw = await apiGet<unknown>(appendQuery("/api/admin/media/picker", params));
  const result = toPickerBrowseResult(raw);
  if (!result) throw new Error("invalid_picker_response");
  return result;
}

export async function listPickerTags(input: MediaTagListInput = {}): Promise<MediaPickerTagPage> {
  const params = new URLSearchParams();
  if (input.q !== undefined && input.q !== "") params.set("q", input.q);
  params.set("limit", String(input.limit ?? MEDIA_PICKER_TAG_PAGE_SIZE));
  params.set("offset", String(input.offset ?? 0));
  const raw = await apiGet<unknown>(appendQuery("/api/admin/media/picker/tags", params));
  const result = toPickerTagPage(raw);
  if (!result) throw new Error("invalid_picker_tag_response");
  return result;
}

export async function selectMediaPicker(
  input: MediaPickerSelectInput,
): Promise<MediaPickerSelectResult> {
  const raw = await apiPost<unknown>("/api/admin/media/picker/select", {
    assetId: input.assetId,
    target: input.target,
  });
  if (isRecord(raw) && isString(raw.key) && isString(raw.assetId)) {
    return { key: raw.key, assetId: raw.assetId };
  }
  throw new Error("invalid_picker_select_response");
}

export async function reconcileMediaPickerUpload(
  input: MediaPickerReconcileInput,
): Promise<MediaPickerReconcileResult> {
  const raw = await apiPost<unknown>("/api/admin/media/picker/reconcile", {
    assetId: input.assetId,
    target: input.target,
    tagIds: input.tagIds,
  });
  if (
    isRecord(raw) &&
    isString(raw.assetId) &&
    (raw.target === "home" || raw.target === "admin") &&
    isString(raw.key) &&
    isString(raw.libraryKey)
  ) {
    return {
      assetId: raw.assetId,
      target: raw.target,
      key: raw.key,
      libraryKey: raw.libraryKey,
    };
  }
  throw new Error("invalid_picker_reconcile_response");
}

export async function fetchDerivativeStatus(
  assetIds: string[],
  signal?: AbortSignal,
): Promise<MediaManifest[]> {
  const raw = await apiRequest<unknown>("/api/admin/media/derivative-status", {
    method: "POST",
    body: { assetIds },
    signal,
  });
  if (!isMediaManifestBatch(raw)) throw new Error("invalid_derivative_status_response");
  return raw.items;
}

export async function fetchPublicBackgroundStatus(
  assetId: string,
  signal?: AbortSignal,
): Promise<MediaManifest[]> {
  const raw = await apiRequest<unknown>(
    `/api/media/background-status?assetId=${encodeURIComponent(assetId)}`,
    { signal },
  );
  if (!isMediaManifestBatch(raw)) throw new Error("invalid_background_status_response");
  return raw.items;
}

function parsePayloadError(payload: unknown): string | null {
  if (isRecord(payload) && isString(payload.error) && payload.error.length > 0) {
    return payload.error;
  }
  return null;
}

function isUploadCapability(value: unknown): value is UploadCapability {
  return (
    isRecord(value) &&
    isString(value.token) &&
    isFiniteNumber(value.maxBytes) &&
    isFiniteNumber(value.exp) &&
    isString(value.uploadUrl)
  );
}

export async function requestUploadCapability(
  request: UploadCapabilityRequest,
  signal?: AbortSignal,
): Promise<UploadCapability> {
  const payload = await apiRequest<unknown>("/api/admin/media/upload-capability", {
    method: "POST",
    body: request,
    signal,
  });
  if (!isUploadCapability(payload)) throw new Error("invalid_upload_capability");
  return {
    token: payload.token,
    maxBytes: payload.maxBytes,
    exp: payload.exp,
    uploadUrl: payload.uploadUrl,
  };
}

function assertFinalizeSuccess(payload: unknown): void {
  if (isRecord(payload) && payload.success === false) {
    throw new ApiError(200, parsePayloadError(payload) ?? "finalize_failed");
  }
}

export async function finalizeLibraryUpload(
  assetId: string,
  visibility: MediaVisibility,
  tagIds: string[],
  signal?: AbortSignal,
): Promise<void> {
  const payload = await apiRequest<unknown>("/api/admin/media/finalize", {
    method: "POST",
    body: { assetId, target: "library", visibility, tagIds },
    signal,
  });
  assertFinalizeSuccess(payload);
}

export async function finalizePickerUpload(
  assetId: string,
  target: "home" | "admin",
  tagIds: string[],
  signal?: AbortSignal,
): Promise<void> {
  const payload = await apiRequest<unknown>("/api/admin/media/finalize", {
    method: "POST",
    body: { assetId, target, tagIds },
    signal,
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
          if (isRecord(parsed) && isString(parsed.assetId)) assetId = parsed.assetId;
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

export function uploadErrorCodeFromTusMessage(message: string): string | undefined {
  return errorCodeFromBody(message);
}

export function mediaImageUrl(scope: MediaUrlScope, assetId: string, file: string): string {
  return mediaFileUrl(scope, assetId, file);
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

export function isAllowedPickerKind(kind: MediaKind): boolean {
  return MEDIA_PICKER_ALLOWED_KINDS.includes(kind);
}

// Keep tree-shakeable guard helpers available to callers without re-exporting
// server-only types.
export const mediaApiGuards = {
  isAllowedPickerKind,
  isMediaManifest,
  toReferenceTags,
};
