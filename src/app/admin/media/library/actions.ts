"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/admin/form";
import { isAdmin } from "@/lib/auth";
import { isRecord, isString } from "@/lib/guards";
import {
  MEDIA_TAG_ID_PATTERN,
  MEDIA_TAG_PAGE_MAX,
  MEDIA_TAG_PAGE_SIZE,
  type MediaActionResult,
  type MediaLibrarySetTagsInput,
  type MediaLibrarySetTagsResult,
  type MediaReferenceTagView,
  type MediaTagCreateInput,
  type MediaTagDeleteInput,
  type MediaTagListInput,
  type MediaTagPageView,
  type MediaTagRenameInput,
  type MediaTagView,
} from "@/lib/media-admin-types";
import { mediaActionFailure } from "@/lib/media-action-errors";
import {
  createLibraryTag,
  deleteLibraryItem,
  deleteLibraryTag,
  getLibraryTag,
  listLibraryTags,
  renameLibraryTag,
  replaceLibraryItemTags,
} from "@/lib/media-library";
import {
  parseLimitOption,
  parseOffsetOption,
  parseSearchQuery,
  parseTagIdList,
} from "@/lib/media-input";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import { MediaServiceError, type MediaTag } from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";

const LIBRARY_PATH = "/admin/media/library";
const MEDIA_PATH = "/admin/media";
const LIBRARY_ASSET_ROUTE = "/admin/media/asset/[id]";
const AMBIGUOUS_TIMEOUT =
  "The media service timed out. The change may have been applied; refresh to check.";
const QUERY_ERROR =
  "Enter a search query of at most 128 characters without control characters.";
const INVALID_TAG_NAME =
  "Tag names must be 1–64 characters with no control or line separator characters.";
const MAX_TAG_INPUT_CODE_POINTS = 1024;

function toTagView(tag: MediaTag): MediaTagView {
  return {
    id: tag.id,
    namespace: tag.namespace,
    name: tag.name,
    referenceCount: tag.referenceCount,
    createdAt: tag.createdAt,
    updatedAt: tag.updatedAt,
  };
}

function toReferenceTagView(tag: { id: string; name: string }): MediaReferenceTagView {
  return { id: tag.id, name: tag.name };
}

function validTagNameInput(value: unknown): value is string {
  return (
    isString(value) &&
    value.length > 0 &&
    Array.from(value).length <= MAX_TAG_INPUT_CODE_POINTS
  );
}

function revalidateTagPaths(): void {
  revalidatePath(LIBRARY_PATH);
  revalidatePath(MEDIA_PATH);
  revalidatePath(LIBRARY_ASSET_ROUTE, "page");
}

export async function deleteLibraryItemAction(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };

  const raw = formData.get("mediaId");
  const mediaId = typeof raw === "string" ? raw.trim() : "";
  if (!mediaId) return { success: false, error: "Missing media item." };
  if (!MEDIA_ID_PATTERN.test(mediaId)) {
    return { success: false, error: "Invalid media item." };
  }

  try {
    await deleteLibraryItem(mediaId);
    revalidatePath(LIBRARY_PATH);
    revalidatePath(LIBRARY_ASSET_ROUTE, "page");
    return { success: true };
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut) {
      return { success: false, error: AMBIGUOUS_TIMEOUT };
    }
    logServerFailure("library delete", error);
    return { success: false, error: "Failed to delete the library item." };
  }
}

export async function listLibraryTagsAction(
  input: MediaTagListInput = {},
): Promise<MediaActionResult<MediaTagPageView>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : {};
  const query = parseSearchQuery(record.q);
  if (!query.ok) return { success: false, error: QUERY_ERROR };
  const limit = parseLimitOption(record.limit, MEDIA_TAG_PAGE_SIZE, MEDIA_TAG_PAGE_MAX);
  if (limit === null) return { success: false, error: "Invalid pagination." };
  const offset = parseOffsetOption(record.offset);
  if (offset === null) return { success: false, error: "Invalid pagination." };
  try {
    const page = await listLibraryTags({
      limit,
      offset,
      ...(query.value === undefined ? {} : { q: query.value }),
    });
    return {
      success: true,
      data: {
        items: page.items.map(toTagView),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
      },
    };
  } catch (error) {
    return mediaActionFailure("library tag list", error, "Could not load tags.");
  }
}

export async function getLibraryTagAction(
  input: MediaTagDeleteInput,
): Promise<MediaActionResult<MediaTagView>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record || !isString(record.tagId) || !MEDIA_TAG_ID_PATTERN.test(record.tagId)) {
    return { success: false, error: "Invalid tag." };
  }
  try {
    const tag = await getLibraryTag(record.tagId);
    if (!tag) return { success: false, error: "That tag no longer exists." };
    return { success: true, data: toTagView(tag) };
  } catch (error) {
    return mediaActionFailure("library tag read", error, "Could not load the tag.");
  }
}

export async function createLibraryTagAction(
  input: MediaTagCreateInput,
): Promise<MediaActionResult<MediaTagView>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record || !validTagNameInput(record.name)) {
    return { success: false, error: INVALID_TAG_NAME };
  }
  try {
    const tag = await createLibraryTag(record.name);
    revalidateTagPaths();
    return { success: true, data: toTagView(tag) };
  } catch (error) {
    return mediaActionFailure("library tag create", error, "Failed to create the tag.");
  }
}

export async function renameLibraryTagAction(
  input: MediaTagRenameInput,
): Promise<MediaActionResult<MediaTagView>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record || !isString(record.tagId) || !MEDIA_TAG_ID_PATTERN.test(record.tagId)) {
    return { success: false, error: "Invalid tag." };
  }
  if (!validTagNameInput(record.name)) {
    return { success: false, error: INVALID_TAG_NAME };
  }
  const { tagId, name } = record;
  try {
    const tag = await renameLibraryTag(tagId, name);
    revalidateTagPaths();
    return { success: true, data: toTagView(tag) };
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut) {
      try {
        const current = await getLibraryTag(tagId);
        if (current && current.name === name) {
          revalidateTagPaths();
          return { success: true, data: toTagView(current) };
        }
      } catch {
        // A read that also fails cannot confirm the rename.
      }
    }
    return mediaActionFailure("library tag rename", error, "Failed to rename the tag.");
  }
}

export async function deleteLibraryTagAction(
  input: MediaTagDeleteInput,
): Promise<MediaActionResult> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record || !isString(record.tagId) || !MEDIA_TAG_ID_PATTERN.test(record.tagId)) {
    return { success: false, error: "Invalid tag." };
  }
  try {
    await deleteLibraryTag(record.tagId);
    revalidateTagPaths();
    return { success: true };
  } catch (error) {
    return mediaActionFailure("library tag delete", error, "Failed to delete the tag.");
  }
}

export async function setLibraryItemTagsAction(
  input: MediaLibrarySetTagsInput,
): Promise<MediaActionResult<MediaLibrarySetTagsResult>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record) return { success: false, error: "Invalid tag selection." };
  if (!isString(record.mediaId) || !MEDIA_ID_PATTERN.test(record.mediaId)) {
    return { success: false, error: "Invalid media item." };
  }
  const parsed = parseTagIdList(record.tagIds, { required: true });
  if (!parsed.ok) {
    if (parsed.code === "too_many_tags") {
      return { success: false, error: "A reference can have at most 32 tags." };
    }
    if (parsed.code === "invalid_tag_id") {
      return { success: false, error: "One of the selected tags is invalid or no longer available." };
    }
    return { success: false, error: "The tag selection is invalid." };
  }
  try {
    const response = await replaceLibraryItemTags(record.mediaId, parsed.tagIds);
    revalidatePath(LIBRARY_PATH);
    revalidatePath(MEDIA_PATH);
    revalidatePath(LIBRARY_ASSET_ROUTE, "page");
    return {
      success: true,
      data: { tags: response.ref.tags.map(toReferenceTagView) },
    };
  } catch (error) {
    return mediaActionFailure(
      "library tag assignment",
      error,
      "Failed to update the library item tags.",
    );
  }
}
