import type {
  MediaPickerBrowseResult,
  MediaPickerTagPage,
  MediaReferenceTagView,
  MediaTagPageView,
  MediaTagView,
} from "@/lib/media-admin-types";
import type { MediaManifest, MediaVisibility } from "@/lib/media-manifest";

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

export interface MediaBackgroundRef {
  mediaId: string;
  manifest: MediaManifest;
  capability?: string | null;
}

export interface MediaPickerPreload<T> {
  data: T | null;
  unavailable: boolean;
}

export interface AdminMediaPageData {
  homeBackground: MediaBackgroundRef | null;
  homePicker: MediaPickerPreload<MediaPickerBrowseResult>;
  adminPicker: MediaPickerPreload<MediaPickerBrowseResult>;
  pickerTags: MediaPickerPreload<MediaPickerTagPage>;
  mediaSettings: MediaSettings | null;
  stats: MediaStats | null;
  uploadTimeoutMs: number;
}

export interface MediaLibraryItem {
  key: string;
  mediaId: string;
  originalName: string;
  ext: string;
  mime: string;
  kind: MediaManifest["kind"];
  visibility: MediaVisibility;
  tags: MediaReferenceTagView[];
  width: number | null;
  height: number | null;
  createdAt: string;
}

export interface MediaLibraryPage {
  items: MediaLibraryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AdminMediaLibraryData {
  visibility: MediaVisibility;
  page: MediaLibraryPage;
  manifests: Record<string, MediaManifest>;
  capability: string | null;
  activeTag: MediaTagView | null;
  tagFilterUnavailable: boolean;
  tagPage: MediaTagPageView | null;
  tagsUnavailable: boolean;
  uploadMaxParallel: number;
  uploadTimeoutMs: number;
  listError: string | null;
}

export interface MediaLibraryQuery {
  visibility: MediaVisibility;
  q?: string;
  tag?: string;
  offset?: number;
  limit?: number;
}

export interface MediaTagQuery {
  q?: string;
  limit?: number;
  offset?: number;
}

export interface MediaAssetDetailData {
  assetId: string;
  key: string;
  visibility: MediaVisibility;
  tags: MediaReferenceTagView[];
  manifest: MediaManifest;
  capability: string | null;
}

export interface UploadCapability {
  token: string;
  maxBytes: number;
  exp: number;
  uploadUrl: string;
}

export interface UploadCapabilityRequest {
  maxBytes: number;
  visibility: MediaVisibility;
  kind?: MediaManifest["kind"];
  ttl: number;
}

export interface FinalizeLibraryInput {
  assetId: string;
  visibility: MediaVisibility;
}

export interface FinalizePickerInput {
  assetId: string;
  target: "home" | "admin";
  tagIds: string[];
}

export interface MediaLibraryCardView {
  key: string;
  mediaId: string;
  originalName: string;
  kindLabel: string;
  badge: string | null;
  view: import("@/lib/media-delivery").MediaDeliveryView | null;
  visibility: MediaVisibility;
  tags: MediaReferenceTagView[];
}

export type { MediaPickerBrowseResult, MediaPickerTagPage };
