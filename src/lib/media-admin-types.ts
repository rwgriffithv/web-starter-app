import type { MediaKind, MediaVisibility } from "./media-manifest";

/**
 * Client-safe result and view types shared by media Server Actions and the
 * client components that call them. Server-only service types stay in
 * `media-client.ts`.
 */
export interface MediaActionResult<T = undefined> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface MediaReferenceTagView {
  id: string;
  name: string;
}

export interface MediaTagSummary {
  id: string;
  name: string;
  referenceCount: number;
}

export interface MediaTagView extends MediaTagSummary {
  namespace: string;
  createdAt: string;
  updatedAt: string;
}

export interface MediaTagPageView {
  items: MediaTagView[];
  total: number;
  limit: number;
  offset: number;
}

export type MediaPickerTarget = "home" | "admin";

export interface MediaPickerBrowseItem {
  key: string;
  assetId: string;
  originalName: string;
  kind: MediaKind;
  visibility: MediaVisibility;
  tags: MediaReferenceTagView[];
}

export interface MediaPickerBrowseResult {
  items: MediaPickerBrowseItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface MediaPickerTagOption {
  id: string;
  name: string;
  referenceCount: number;
}

export interface MediaPickerTagPage {
  items: MediaPickerTagOption[];
  total: number;
  limit: number;
  offset: number;
}

export interface MediaPickerBrowseInput {
  target: MediaPickerTarget;
  q?: string;
  tag?: string;
  kinds?: MediaKind[];
  offset?: number;
  limit?: number;
}

export interface MediaPickerSelectInput {
  assetId: string;
  target: MediaPickerTarget;
}

export interface MediaPickerReconcileInput {
  assetId: string;
  target: MediaPickerTarget;
  tagIds?: string[];
}

export interface MediaPickerSelectResult {
  key: string;
  assetId: string;
}

export interface MediaPickerReconcileResult {
  assetId: string;
  target: MediaPickerTarget;
  key: string;
  libraryKey: string;
}

export interface MediaTagListInput {
  q?: string;
  offset?: number;
  limit?: number;
}

export interface MediaTagCreateInput {
  name: string;
}

export interface MediaTagRenameInput {
  tagId: string;
  name: string;
}

export interface MediaTagDeleteInput {
  tagId: string;
}

export interface MediaLibrarySetTagsInput {
  mediaId: string;
  tagIds: string[];
}

export interface MediaLibrarySetTagsResult {
  tags: MediaReferenceTagView[];
}

/** Media-server tag ids are 64 lowercase hexadecimal characters. */
export const MEDIA_TAG_ID_PATTERN = /^[0-9a-f]{64}$/;

/** Mirrors the media service's per-reference tag cap as an input affordance. */
export const MEDIA_MAX_REFERENCE_TAGS = 32;

/** Mirrors the media service's raw search-query bound before normalization. */
export const MEDIA_MAX_QUERY_CODE_POINTS = 128;

/** UI page sizes kept small so every server round-trip stays bounded. */
export const MEDIA_LIBRARY_PAGE_SIZE = 24;
export const MEDIA_PICKER_PAGE_SIZE = 12;
export const MEDIA_TAG_PAGE_SIZE = 20;
export const MEDIA_PICKER_TAG_PAGE_SIZE = MEDIA_TAG_PAGE_SIZE;
export const MEDIA_TAG_PAGE_MAX = 50;

export const MEDIA_PICKER_TARGET_VISIBILITY: Record<MediaPickerTarget, MediaVisibility> = {
  home: "public",
  admin: "private",
};

export const MEDIA_PICKER_TARGET_KEY: Record<MediaPickerTarget, string> = {
  home: "home_background",
  admin: "admin_background",
};

export const MEDIA_PICKER_ALLOWED_KINDS: readonly MediaKind[] = ["image", "video"];
