"use server";

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, HOME_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { isRecord, isString } from "@/lib/guards";
import {
  getMediaAsset,
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  putMediaReference,
  getMediaSettings,
  updateMediaSettings,
  type MediaMetadata,
  type MediaReferenceResponse,
} from "@/lib/media-client";
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_PAGE_SIZE,
  MEDIA_PICKER_TARGET_KEY,
  MEDIA_PICKER_TARGET_VISIBILITY,
  MEDIA_TAG_PAGE_MAX,
  MEDIA_TAG_PAGE_SIZE,
  type MediaPickerBrowseInput,
  type MediaPickerBrowseItem,
  type MediaPickerBrowseResult,
  type MediaPickerReconcileInput,
  type MediaPickerReconcileResult,
  type MediaPickerSelectInput,
  type MediaPickerSelectResult,
  type MediaPickerTagPage,
  type MediaPickerTarget,
  type MediaActionResult,
  type MediaTagListInput,
} from "@/lib/media-admin-types";
import {
  mediaActionFailure,
  logMediaActionFailure,
} from "@/lib/media-action-errors";
import {
  getLibraryTag,
  libraryReferenceKey,
  listLibraryPage,
  listLibraryTags,
} from "@/lib/media-library";
import {
  isValidTagId,
  parseLimitOption,
  parseOffsetOption,
  parsePickerKindsOption,
  parsePickerTargetOption,
  parseSearchQuery,
  parseTagIdList,
} from "@/lib/media-input";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import { logServerFailure } from "@/lib/observability";
import type { ActionState } from "@/components/admin/form";

const AMBIGUOUS_TIMEOUT =
  "The media service timed out. The change may have been applied; refresh to check.";

const QUERY_ERROR =
  "Enter a search query of at most 128 characters without control characters.";

function failure(error: unknown, fallback: string): ActionState {
  if (error instanceof MediaServiceError && error.timedOut) {
    return { success: false, error: AMBIGUOUS_TIMEOUT };
  }
  logServerFailure("media action", error);
  return { success: false, error: fallback };
}

async function settingsApplied(patch: Record<string, number>): Promise<boolean> {
  try {
    const current = await getMediaSettings();
    return Object.entries(patch).every(([key, value]) => current.settings[key] === value);
  } catch (error) {
    // A read that also fails cannot confirm the write.
    logServerFailure("media settings confirmation", error);
    return false;
  }
}

export async function clearBackground(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const target = formData.get("target");
  if (target !== "home" && target !== "admin") {
    return { success: false, error: "Invalid background target." };
  }
  const key = target === "admin" ? ADMIN_BACKGROUND_KEY : HOME_BACKGROUND_KEY;
  try {
    await setBackground(key, null);
    revalidatePath("/");
    revalidatePath("/admin");
    revalidatePath("/admin/media");
    return { success: true };
  } catch (error) {
    return failure(error, "Failed to remove the background.");
  }
}

export async function saveMediaSettings(
  _prevState: ActionState | null,
  formData: FormData,
): Promise<ActionState> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const patch: Record<string, number> = {};
  const invalid: string[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("setting_")) continue;
    const raw = String(value).trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed)) {
      invalid.push(key.slice("setting_".length));
      continue;
    }
    patch[key.slice("setting_".length)] = parsed;
  }
  if (invalid.length > 0) {
    return { success: false, error: `Invalid value for: ${invalid.join(", ")}.` };
  }
  if (Object.keys(patch).length === 0) {
    return { success: false, error: "No settings provided." };
  }
  try {
    await updateMediaSettings(patch);
    revalidatePath("/admin/media");
    return { success: true };
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut && (await settingsApplied(patch))) {
      revalidatePath("/admin/media");
      return { success: true };
    }
    return failure(error, "Failed to update media settings.");
  }
}

function pickerKindsMatchTarget(asset: MediaMetadata, target: MediaPickerTarget): boolean {
  return (
    asset.visibility === MEDIA_PICKER_TARGET_VISIBILITY[target] &&
    MEDIA_PICKER_ALLOWED_KINDS.includes(asset.kind)
  );
}

function toBrowseItem(item: Awaited<ReturnType<typeof listLibraryPage>>["items"][number]): MediaPickerBrowseItem {
  return {
    key: item.key,
    assetId: item.mediaId,
    originalName: item.originalName,
    kind: item.kind,
    visibility: item.visibility,
    tags: item.tags.map((tag) => ({ id: tag.id, name: tag.name })),
  };
}

/**
 * Bounded picker browse/search. The visibility is derived from the target
 * server-side; only live `library:` references for that visibility and the
 * target's allowed kinds are returned.
 */
export async function browseMediaPickerAction(
  input: MediaPickerBrowseInput,
): Promise<MediaActionResult<MediaPickerBrowseResult>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record) return { success: false, error: "Invalid media picker request." };
  const target = parsePickerTargetOption(record.target);
  if (!target) return { success: false, error: "Invalid media picker target." };
  const query = parseSearchQuery(record.q);
  if (!query.ok) return { success: false, error: QUERY_ERROR };
  const kinds = parsePickerKindsOption(record.kinds);
  if (!kinds) return { success: false, error: "Select at least one valid media kind." };
  const limit = parseLimitOption(record.limit, MEDIA_PICKER_PAGE_SIZE, 50);
  if (limit === null) return { success: false, error: "Invalid pagination." };
  const offset = parseOffsetOption(record.offset);
  if (offset === null) return { success: false, error: "Invalid pagination." };

  let tag: string | undefined;
  if (record.tag !== undefined && record.tag !== "") {
    if (!isValidTagId(record.tag)) {
      return { success: false, error: "The selected tag filter is invalid." };
    }
    try {
      const resolved = await getLibraryTag(record.tag);
      if (!resolved) {
        return { success: false, error: "The selected tag is no longer available." };
      }
    } catch (error) {
      return mediaActionFailure("picker tag filter", error, "Could not load the tag filter.");
    }
    tag = record.tag;
  }

  try {
    const page = await listLibraryPage({
      visibility: MEDIA_PICKER_TARGET_VISIBILITY[target],
      kinds,
      limit,
      offset,
      ...(query.value === undefined ? {} : { q: query.value }),
      ...(tag === undefined ? {} : { tag }),
    });
    return {
      success: true,
      data: {
        items: page.items.map(toBrowseItem),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
      },
    };
  } catch (error) {
    return mediaActionFailure("picker browse", error, "Could not load media items.");
  }
}

export async function listMediaPickerTagsAction(
  input: MediaTagListInput = {},
): Promise<MediaActionResult<MediaPickerTagPage>> {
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
        items: page.items.map((tag) => ({
          id: tag.id,
          name: tag.name,
          referenceCount: tag.referenceCount,
        })),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
      },
    };
  } catch (error) {
    return mediaActionFailure("picker tag list", error, "Could not load tags.");
  }
}

async function referenceMatches(
  namespace: string,
  key: string,
  assetId: string,
): Promise<boolean> {
  try {
    const { ref } = await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    return ref.assetId === assetId;
  } catch {
    // A read that also fails cannot confirm the write.
    return false;
  }
}

/**
 * Revalidate a picker selection at action time and repoint the background
 * reference with an explicit empty tag set. The old target is untouched on
 * any rejection.
 */
export async function selectMediaPickerAction(
  input: MediaPickerSelectInput,
): Promise<MediaActionResult<MediaPickerSelectResult>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record) return { success: false, error: "Invalid media picker request." };
  const target = parsePickerTargetOption(record.target);
  if (!target) return { success: false, error: "Invalid media picker target." };
  if (!isString(record.assetId) || !MEDIA_ID_PATTERN.test(record.assetId)) {
    return { success: false, error: "Invalid media item." };
  }
  const assetId = record.assetId;
  const namespace = mediaReferenceNamespace();
  const libraryKey = libraryReferenceKey(assetId);
  const targetKey = MEDIA_PICKER_TARGET_KEY[target];

  try {
    let asset: MediaMetadata;
    try {
      asset = await getMediaAsset(assetId, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    } catch (error) {
      if (error instanceof MediaServiceError && error.status === 404) {
        return { success: false, error: "That media asset no longer exists." };
      }
      throw error;
    }
    if (!pickerKindsMatchTarget(asset, target)) {
      return { success: false, error: "The media asset does not match this target." };
    }

    let reference: MediaReferenceResponse;
    try {
      reference = await getMediaReference(namespace, libraryKey, {
        timeoutMs: MEDIA_READ_TIMEOUT_MS,
      });
    } catch (error) {
      if (error instanceof MediaServiceError && error.status === 404) {
        return { success: false, error: "That library item is no longer available." };
      }
      throw error;
    }
    if (
      reference.ref.namespace !== namespace ||
      reference.ref.key !== libraryKey ||
      reference.ref.assetId !== assetId ||
      reference.asset.id !== assetId ||
      !pickerKindsMatchTarget(reference.asset, target)
    ) {
      return { success: false, error: "That library item is no longer available." };
    }

    try {
      await putMediaReference(namespace, targetKey, assetId, {}, []);
    } catch (error) {
      const reconciled =
        error instanceof MediaServiceError &&
        error.timedOut &&
        (await referenceMatches(namespace, targetKey, assetId));
      if (!reconciled) throw error;
    }
    revalidatePath("/admin/media");
    revalidatePath("/admin/media/library");
    revalidatePath("/");
    revalidatePath("/admin");
    return { success: true, data: { key: targetKey, assetId } };
  } catch (error) {
    return mediaActionFailure(
      "picker selection",
      error,
      "Could not select the media item.",
      "The media service timed out. The selection may have been applied; refresh to check.",
    );
  }
}

async function readReferenceOrNull(
  namespace: string,
  key: string,
): Promise<MediaReferenceResponse | null> {
  try {
    return await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Read-only reconciliation after a picker finalize timeout. Success is
 * reported only when the target points at the uploaded asset and the matching
 * library reference exists with the expected tags. No writes are performed.
 */
export async function reconcileMediaPickerUploadAction(
  input: MediaPickerReconcileInput,
): Promise<MediaActionResult<MediaPickerReconcileResult>> {
  if (!(await isAdmin())) return { success: false, error: "Unauthorized." };
  const record = isRecord(input) ? input : null;
  if (!record) return { success: false, error: "Invalid media picker request." };
  const target = parsePickerTargetOption(record.target);
  if (!target) return { success: false, error: "Invalid media picker target." };
  if (!isString(record.assetId) || !MEDIA_ID_PATTERN.test(record.assetId)) {
    return { success: false, error: "Invalid media item." };
  }
  const parsedTags = parseTagIdList(record.tagIds, { required: false });
  if (!parsedTags.ok) {
    return { success: false, error: "The tag selection is invalid." };
  }
  const assetId = record.assetId;
  const namespace = mediaReferenceNamespace();
  const libraryKey = libraryReferenceKey(assetId);
  const targetKey = MEDIA_PICKER_TARGET_KEY[target];

  try {
    const [targetRef, libraryRef] = await Promise.all([
      readReferenceOrNull(namespace, targetKey),
      readReferenceOrNull(namespace, libraryKey),
    ]);
    const targetMatches =
      targetRef !== null &&
      targetRef.ref.namespace === namespace &&
      targetRef.ref.key === targetKey &&
      targetRef.ref.assetId === assetId &&
      targetRef.asset.id === assetId &&
      pickerKindsMatchTarget(targetRef.asset, target);
    const libraryMatches =
      libraryRef !== null &&
      libraryRef.ref.namespace === namespace &&
      libraryRef.ref.key === libraryKey &&
      libraryRef.ref.assetId === assetId &&
      libraryRef.asset.id === assetId &&
      pickerKindsMatchTarget(libraryRef.asset, target);
    if (!targetMatches || !libraryMatches) {
      return {
        success: false,
        error: "The upload could not be confirmed. Refresh to check before retrying.",
      };
    }
    if (libraryRef.ref.tags.length !== parsedTags.tagIds.length) {
      return {
        success: false,
        error: "The upload could not be confirmed. Refresh to check before retrying.",
      };
    }
    const currentTags = new Set(libraryRef.ref.tags.map((tag) => tag.id));
    if (!parsedTags.tagIds.every((id) => currentTags.has(id))) {
      return {
        success: false,
        error: "The upload could not be confirmed. Refresh to check before retrying.",
      };
    }
    return {
      success: true,
      data: {
        assetId,
        target,
        key: targetKey,
        libraryKey,
      },
    };
  } catch (error) {
    // Reconcile is best-effort; keep raw error content out of logs and UI.
    logMediaActionFailure("picker reconcile", error);
    return {
      success: false,
      error: "The upload could not be confirmed. Refresh to check before retrying.",
    };
  }
}
