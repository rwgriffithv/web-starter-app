<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { ApiError } from "../api";
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_PAGE_SIZE,
  type MediaPickerBrowseItem,
  type MediaPickerBrowseResult,
  type MediaPickerBrowseVisibility,
  type MediaPickerTagPage,
  type MediaPickerTarget,
} from "@/lib/media-admin-types";
import type { MediaKind, MediaVisibility } from "@/lib/media-manifest";
import {
  BackgroundUploadError,
  browseMediaPicker,
  finalizePickerUpload,
  reconcileMediaPickerUpload,
  selectMediaPicker,
  uploadBackgroundFile,
} from "../api";
import { mediaActionErrorText } from "../errors";
import {
  formatUploadTimeout,
  friendlyPickerFinalizeError,
  friendlyPickerUploadFailure,
  pickerSimpleFileError,
} from "../uploadErrors";
import { useTagDraft } from "../composables/useTagDraft";
import PickerTagFilterControls from "./PickerTagFilterControls.vue";
import UploadTagEditor from "./UploadTagEditor.vue";

const TARGET_TITLE: Record<MediaPickerTarget, string> = {
  home: "Home Page Background",
  admin: "Admin Background",
};

const BROWSE_VISIBILITY_OPTIONS: readonly { value: MediaPickerBrowseVisibility; label: string }[] =
  [
    { value: "all", label: "All" },
    { value: "public", label: "Public" },
    { value: "private", label: "Private" },
  ];

const props = withDefaults(
  defineProps<{
    target: MediaPickerTarget;
    accept: string;
    uploadTimeoutMs: number;
    initialBrowse?: MediaPickerBrowseResult | null;
    initialBrowseUnavailable?: boolean;
    initialTags?: MediaPickerTagPage | null;
    initialTagsUnavailable?: boolean;
  }>(),
  {
    initialBrowse: null,
    initialBrowseUnavailable: false,
    initialTags: null,
    initialTagsUnavailable: false,
  },
);

const emit = defineEmits<{ changed: [] }>();

const tab = ref<"upload" | "browse">("upload");
let disposed = false;
const activeControllers = new Set<AbortController>();
let browseController: AbortController | null = null;

function createController(): AbortController {
  const controller = new AbortController();
  activeControllers.add(controller);
  return controller;
}

function releaseController(controller: AbortController): void {
  activeControllers.delete(controller);
}

onBeforeUnmount(() => {
  disposed = true;
  for (const controller of activeControllers) controller.abort();
  activeControllers.clear();
  browseController = null;
});

type UploadState = "idle" | "uploading" | "finalizing" | "error" | "done";
const uploadState = ref<UploadState>("idle");
const uploadProgress = ref(0);
const uploadError = ref<string | null>(null);
const uploadNotice = ref<string | null>(null);
const tagDraft = useTagDraft();
const uploadPending = computed(
  () => uploadState.value === "uploading" || uploadState.value === "finalizing",
);
const uploadTagLocked = computed(() => uploadPending.value || tagDraft.pending);

const browse = ref<MediaPickerBrowseResult | null>(
  props.initialBrowse === null ? null : { ...props.initialBrowse },
);
const browsePending = ref(false);
const browseError = ref<string | null>(
  props.initialBrowseUnavailable ? "Library media is unavailable right now." : null,
);
const browseQueryInput = ref("");
const browseTagId = ref("");
const browseTagName = ref<string | null>(null);
const browseKinds = ref<MediaKind[]>([...MEDIA_PICKER_ALLOWED_KINDS]);
const browseVisibility = ref<MediaPickerBrowseVisibility>("all");
const appliedFilters = ref<{
  q: string;
  tag: string;
  kinds: MediaKind[];
  visibility: MediaPickerBrowseVisibility;
}>({
  q: "",
  tag: "",
  kinds: [...MEDIA_PICKER_ALLOWED_KINDS],
  visibility: "all",
});
const selectionPending = ref(false);
const selectionError = ref<string | null>(null);
const selectionNotice = ref<string | null>(null);
const pending = computed(
  () => uploadPending.value || browsePending.value || selectionPending.value,
);
const uploadFeedback = computed<ActionState | null>(() => {
  if (uploadState.value === "error" && uploadError.value !== null) {
    return { success: false, error: uploadError.value };
  }
  if (uploadState.value === "done" && uploadNotice.value !== null) {
    return { success: true };
  }
  return null;
});
const uploadPendingText = computed(() =>
  uploadState.value === "uploading" ? `Uploading... ${uploadProgress.value}%` : "Publishing...",
);
const selectionFeedback = computed<ActionState | null>(() => {
  if (selectionError.value !== null) return { success: false, error: selectionError.value };
  if (selectionNotice.value !== null) return { success: true };
  return null;
});

async function reconcileUpload(assetId: string, tagIds: string[]): Promise<boolean> {
  if (disposed) return false;
  const controller = createController();
  try {
    await reconcileMediaPickerUpload({ assetId, target: props.target, tagIds }, controller.signal);
    return !disposed && !controller.signal.aborted;
  } catch {
    return false;
  } finally {
    releaseController(controller);
  }
}

function markDone(): void {
  uploadState.value = "done";
  uploadProgress.value = 0;
  uploadNotice.value = "Upload complete.";
}

function markError(message: string): void {
  uploadState.value = "error";
  uploadProgress.value = 0;
  uploadError.value = message;
}

async function finalizeUpload(assetId: string, tagIds: string[]): Promise<void> {
  if (disposed) return;
  uploadState.value = "finalizing";
  uploadError.value = null;
  uploadNotice.value = null;
  let shouldRefresh = false;
  const controller = createController();
  try {
    await finalizePickerUpload(assetId, props.target, tagIds, controller.signal);
    if (disposed || controller.signal.aborted) return;
    tagDraft.reset([]);
    markDone();
    shouldRefresh = true;
  } catch (caught) {
    if (disposed || controller.signal.aborted) return;
    const isTimeout =
      caught instanceof ApiError && (caught.status === 504 || caught.code === "finalize_timeout");
    const isNetwork = caught instanceof ApiError && caught.status === 0;
    if (isTimeout || isNetwork) {
      const confirmed = await reconcileUpload(assetId, tagIds);
      if (disposed) return;
      if (confirmed) {
        tagDraft.reset([]);
        markDone();
      } else {
        markError(
          isTimeout
            ? "The upload timed out and could not be confirmed. Refresh to check before retrying."
            : "The upload could not be confirmed. Refresh to check before retrying.",
        );
      }
      shouldRefresh = true;
    } else {
      markError(friendlyPickerFinalizeError(caught instanceof ApiError ? caught.code : null));
    }
  } finally {
    releaseController(controller);
    if (shouldRefresh && !disposed) emit("changed");
  }
}

async function startUpload(file: File): Promise<void> {
  if (pending.value || tagDraft.pending) return;
  const rejection = pickerSimpleFileError(file);
  if (rejection !== null) {
    uploadState.value = "error";
    uploadError.value = rejection;
    uploadNotice.value = null;
    return;
  }
  uploadState.value = "idle";
  uploadProgress.value = 0;
  uploadError.value = null;
  uploadNotice.value = null;
  const resolved = await tagDraft.commitInput();
  if (disposed || !resolved || pending.value) return;
  const tagIds = tagDraft.tags.map((tag) => tag.id);
  uploadState.value = "uploading";
  uploadProgress.value = 0;
  uploadError.value = null;
  uploadNotice.value = null;

  const uploadController = createController();
  let assetId: string;
  try {
    const result = await uploadBackgroundFile({
      target: props.target,
      file,
      timeoutMs: props.uploadTimeoutMs,
      signal: uploadController.signal,
      onProgress(percent) {
        if (!disposed) uploadProgress.value = percent;
      },
    });
    if (disposed || uploadController.signal.aborted) return;
    assetId = result.assetId;
  } catch (caught) {
    if (disposed || uploadController.signal.aborted) return;
    if (caught instanceof BackgroundUploadError) {
      if (caught.kind === "missing_asset") {
        markError("The media service did not return the created asset.");
      } else if (caught.kind === "network") {
        markError("Network error while uploading.");
      } else if (caught.kind === "timeout") {
        markError(caught.message);
      } else {
        markError(friendlyPickerUploadFailure(caught.code) ?? caught.message);
      }
    } else {
      markError("Upload failed. Try again.");
    }
    return;
  } finally {
    releaseController(uploadController);
  }
  if (disposed) return;
  await finalizeUpload(assetId, tagIds);
}

function handleFileChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const file = target.files?.[0];
  target.value = "";
  if (file) void startUpload(file);
}

interface BrowseParams {
  q: string;
  tag: string;
  kinds: MediaKind[];
  visibility: MediaPickerBrowseVisibility;
  offset: number;
}

async function loadBrowse(params: BrowseParams): Promise<void> {
  if (selectionPending.value) return;
  if (params.kinds.length === 0) {
    browseError.value = "Select at least one media kind.";
    return;
  }
  browseController?.abort();
  const controller = createController();
  browseController = controller;
  browsePending.value = true;
  browseError.value = null;
  selectionError.value = null;
  selectionNotice.value = null;
  try {
    const result = await browseMediaPicker(
      {
        target: props.target,
        kinds: params.kinds,
        offset: params.offset,
        limit: MEDIA_PICKER_PAGE_SIZE,
        ...(props.target === "admin" ? { visibility: params.visibility } : {}),
        ...(params.q === "" ? {} : { q: params.q }),
        ...(params.tag === "" ? {} : { tag: params.tag }),
      },
      controller.signal,
    );
    if (disposed || controller.signal.aborted) return;
    browse.value = result;
    appliedFilters.value = {
      q: params.q,
      tag: params.tag,
      kinds: [...params.kinds],
      visibility: params.visibility,
    };
  } catch (caught) {
    if (disposed || controller.signal.aborted) return;
    browseError.value = mediaActionErrorText(caught, "Could not load media items.");
    browse.value = null;
  } finally {
    releaseController(controller);
    if (browseController === controller) {
      browseController = null;
      browsePending.value = false;
    }
  }
}

async function selectItem(item: MediaPickerBrowseItem): Promise<void> {
  if (pending.value) return;
  selectionPending.value = true;
  selectionError.value = null;
  selectionNotice.value = null;
  const controller = createController();
  try {
    await selectMediaPicker({ assetId: item.assetId, target: props.target }, controller.signal);
    if (disposed || controller.signal.aborted) return;
    selectionNotice.value = `Selected ${item.originalName}.`;
    emit("changed");
  } catch (caught) {
    if (disposed || controller.signal.aborted) return;
    selectionError.value = mediaActionErrorText(caught, "Could not select the media item.");
  } finally {
    releaseController(controller);
    if (!disposed) selectionPending.value = false;
  }
}

function clearBrowseFilters(): void {
  browseQueryInput.value = "";
  browseTagId.value = "";
  browseTagName.value = null;
  browseKinds.value = [...MEDIA_PICKER_ALLOWED_KINDS];
  browseVisibility.value = "all";
  appliedFilters.value = {
    q: "",
    tag: "",
    kinds: [...MEDIA_PICKER_ALLOWED_KINDS],
    visibility: "all",
  };
  void loadBrowse({
    q: "",
    tag: "",
    kinds: [...MEDIA_PICKER_ALLOWED_KINDS],
    visibility: "all",
    offset: 0,
  });
}

function changeBrowseVisibility(event: Event): void {
  if (pending.value) return;
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const value = target.value;
  if (value !== "all" && value !== "public" && value !== "private") return;
  browseVisibility.value = value;
  void loadBrowse({
    q: browseQueryInput.value,
    tag: browseTagId.value,
    kinds: [...browseKinds.value],
    visibility: value,
    offset: 0,
  });
}

function selectBrowseTag(tagId: string, name: string): void {
  if (pending.value) return;
  browseTagId.value = tagId;
  browseTagName.value = name;
  void loadBrowse({
    q: browseQueryInput.value,
    tag: tagId,
    kinds: [...browseKinds.value],
    visibility: browseVisibility.value,
    offset: 0,
  });
}

function clearTagFilter(): void {
  browseTagId.value = "";
  browseTagName.value = null;
  void loadBrowse({
    q: browseQueryInput.value,
    tag: "",
    kinds: [...browseKinds.value],
    visibility: browseVisibility.value,
    offset: 0,
  });
}

function toggleKind(kind: MediaKind): void {
  browseKinds.value = browseKinds.value.includes(kind)
    ? browseKinds.value.filter((item) => item !== kind)
    : [...browseKinds.value, kind];
}

const title = computed(() => TARGET_TITLE[props.target]);
const uploadVisibility = computed<MediaVisibility>(() =>
  props.target === "home" ? "public" : "private",
);
const uploadVisibilityLabel = computed(() =>
  uploadVisibility.value === "public" ? "Public" : "Private",
);
const uploadTimeoutLabel = computed(() => formatUploadTimeout(props.uploadTimeoutMs));
const browseScopeLabel = computed(() => {
  if (props.target !== "admin") return "public";
  switch (browseVisibility.value) {
    case "all":
      return "public and private";
    case "public":
      return "public";
    case "private":
      return "private";
    default:
      return "public and private";
  }
});
const tabId = useId();
const uploadPanelId = computed(() => `${tabId}-upload`);
const browsePanelId = computed(() => `${tabId}-browse`);
const tabUploadId = computed(() => `${tabId}-tab-upload`);
const tabBrowseId = computed(() => `${tabId}-tab-browse`);
const fileInputId = computed(() => `${tabId}-file`);
const browseSearchId = computed(() => `${tabId}-browse-q`);
const browseVisibilityId = computed(() => `${tabId}-browse-visibility`);

const browseItems = computed(() => browse.value?.items ?? []);
const browseTotal = computed(() => browse.value?.total ?? 0);
const browseOffset = computed(() => browse.value?.offset ?? 0);
const browseLimit = computed(() => browse.value?.limit ?? MEDIA_PICKER_PAGE_SIZE);
const hasActiveBrowseFilters = computed(
  () =>
    appliedFilters.value.q !== "" ||
    appliedFilters.value.tag !== "" ||
    browseVisibility.value !== "all" ||
    appliedFilters.value.visibility !== "all" ||
    browseTagId.value !== "",
);
</script>

<template>
  <div class="media-picker" :data-target="props.target" :data-visibility="uploadVisibility">
    <p class="media-picker-context">
      Target: <strong>{{ title }}</strong> · Upload visibility:
      <strong>{{ uploadVisibilityLabel }}</strong>
    </p>
    <div class="media-picker-tabs" role="tablist" :aria-label="`${title} media picker`">
      <button
        type="button"
        role="tab"
        :id="tabUploadId"
        :aria-selected="tab === 'upload'"
        :aria-controls="uploadPanelId"
        class="media-picker-tab"
        :disabled="uploadPending || tagDraft.pending"
        @click="tab = 'upload'"
      >
        Upload
      </button>
      <button
        type="button"
        role="tab"
        :id="tabBrowseId"
        :aria-selected="tab === 'browse'"
        :aria-controls="browsePanelId"
        class="media-picker-tab"
        :disabled="uploadPending || tagDraft.pending"
        @click="tab = 'browse'"
      >
        Browse
      </button>
    </div>

    <div
      v-if="tab === 'upload'"
      role="tabpanel"
      :id="uploadPanelId"
      :aria-labelledby="tabUploadId"
      class="media-picker-panel"
    >
      <p class="media-picker-hint">
        Upload an image or video for this {{ uploadVisibilityLabel.toLowerCase() }} target. The file
        first becomes a same-visibility library entry, then the background reference is updated; the
        old background stays if publishing fails. Optional tags apply only to the new library entry;
        the background target stays untagged.
      </p>
      <p class="media-picker-hint media-picker-upload-limit">
        Uploads must finish within the server-enforced limit of {{ uploadTimeoutLabel }}. Larger
        transfers are unsupported.
      </p>
      <UploadTagEditor :draft="tagDraft" context="picker" :disabled="uploadTagLocked" />
      <div class="media-picker-upload">
        <div class="form-field media-filter-field">
          <label :for="fileInputId">Select image or video</label>
          <input
            :id="fileInputId"
            type="file"
            :accept="props.accept"
            :disabled="uploadPending || selectionPending || tagDraft.pending"
            @change="handleFileChange"
          />
        </div>
        <ActionMessage
          :state="uploadFeedback"
          :pending="uploadPending"
          :pending-text="uploadPendingText"
          :success-text="uploadNotice ?? ''"
        />
      </div>
    </div>

    <div
      v-else
      role="tabpanel"
      :id="browsePanelId"
      :aria-labelledby="tabBrowseId"
      class="media-picker-panel"
    >
      <p class="media-picker-hint">
        Choose from {{ browseScopeLabel }} library media allowed for {{ title }} (image or video).
        Selecting updates only the target reference; it never changes asset visibility.
      </p>
      <form
        class="media-picker-search"
        @submit.prevent="
          loadBrowse({
            q: browseQueryInput,
            tag: browseTagId,
            kinds: [...browseKinds],
            visibility: browseVisibility,
            offset: 0,
          })
        "
      >
        <div v-if="props.target === 'admin'" class="form-field media-filter-field">
          <label :for="browseVisibilityId">Visibility</label>
          <select
            :id="browseVisibilityId"
            :value="browseVisibility"
            :disabled="browsePending || selectionPending"
            @change="changeBrowseVisibility"
          >
            <option
              v-for="option in BROWSE_VISIBILITY_OPTIONS"
              :key="option.value"
              :value="option.value"
            >
              {{ option.label }}
            </option>
          </select>
        </div>
        <div class="form-field media-filter-field">
          <label :for="browseSearchId">Search by filename</label>
          <input
            :id="browseSearchId"
            v-model="browseQueryInput"
            type="search"
            :disabled="browsePending || selectionPending"
            :aria-label="`Search ${browseScopeLabel} media filenames`"
          />
        </div>
        <fieldset class="media-picker-kinds" aria-label="Media kinds">
          <legend>Media kinds</legend>
          <label v-for="kind in MEDIA_PICKER_ALLOWED_KINDS" :key="kind" class="media-tag-checkbox">
            <input
              type="checkbox"
              :checked="browseKinds.includes(kind)"
              :disabled="browsePending || selectionPending"
              :aria-label="`Include ${kind} media`"
              @change="toggleKind(kind)"
            />
            <span>{{ kind }}</span>
          </label>
        </fieldset>
        <button type="submit" class="btn btn-outline" :disabled="browsePending || selectionPending">
          {{ browsePending ? "Searching…" : "Search" }}
        </button>
        <button
          v-if="hasActiveBrowseFilters"
          type="button"
          class="btn btn-outline"
          :disabled="browsePending || selectionPending"
          @click="clearBrowseFilters"
        >
          Clear filters
        </button>
      </form>

      <PickerTagFilterControls
        :initial-tags="props.initialTags"
        :initial-tags-unavailable="props.initialTagsUnavailable"
        :selected-tag-id="browseTagId"
        :disabled="pending"
        @select="selectBrowseTag"
      />
      <p v-if="browseTagId !== ''" class="media-picker-active-filter">
        Active tag filter: <strong>{{ browseTagName ?? browseTagId }}</strong>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="browsePending || selectionPending"
          @click="clearTagFilter"
        >
          Clear tag filter
        </button>
      </p>

      <div v-if="browseError" class="media-picker-unavailable" role="alert">
        <p>{{ browseError }}</p>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="browsePending || selectionPending"
          @click="
            loadBrowse({
              q: browseQueryInput,
              tag: browseTagId,
              kinds: [...browseKinds],
              visibility: browseVisibility,
              offset: browse ? browse.offset : 0,
            })
          "
        >
          Retry loading media
        </button>
      </div>
      <ActionMessage
        :state="selectionFeedback"
        :pending="selectionPending"
        pending-text="Selecting media item..."
        :success-text="selectionNotice ?? ''"
      />

      <template v-if="browse === null">
        <p v-if="!browseError" class="media-picker-empty">No library media loaded.</p>
      </template>
      <p v-else-if="browseItems.length === 0" class="media-picker-empty">
        {{
          hasActiveBrowseFilters
            ? "No matches for the active filters."
            : `No library items are available for ${browseScopeLabel} media. Upload one from the Upload tab first.`
        }}
      </p>
      <ul v-else class="media-picker-items">
        <li v-for="item in browseItems" :key="item.key" class="media-picker-item">
          <div class="media-picker-item-info">
            <strong>{{ item.originalName }}</strong>
            <span class="media-tag-count">
              {{ item.kind }} · {{ item.visibility === "public" ? "Public" : "Private" }}
            </span>
            <span v-if="item.tags.length > 0" class="media-picker-item-tags">
              {{ item.tags.map((tag) => tag.name).join(", ") }}
            </span>
          </div>
          <button
            type="button"
            class="btn btn-outline"
            :disabled="pending"
            :aria-label="`Select ${item.originalName}`"
            @click="selectItem(item)"
          >
            {{ selectionPending ? "Selecting…" : "Select" }}
          </button>
        </li>
      </ul>

      <div v-if="browse !== null" class="media-picker-pagination">
        <button
          type="button"
          class="btn btn-outline"
          :disabled="browsePending || selectionPending || browseOffset === 0"
          @click="
            loadBrowse({
              q: appliedFilters.q,
              tag: appliedFilters.tag,
              kinds: appliedFilters.kinds,
              visibility: appliedFilters.visibility,
              offset: Math.max(0, browseOffset - browseLimit),
            })
          "
        >
          Previous
        </button>
        <span class="media-tag-range">
          {{
            browseTotal === 0
              ? "Showing 0 of 0 media"
              : `Showing ${browseOffset + 1}–${Math.min(
                  browseTotal,
                  browseOffset + browseItems.length,
                )} of ${browseTotal} media`
          }}
        </span>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="browsePending || selectionPending || browseOffset + browseLimit >= browseTotal"
          @click="
            loadBrowse({
              q: appliedFilters.q,
              tag: appliedFilters.tag,
              kinds: appliedFilters.kinds,
              visibility: appliedFilters.visibility,
              offset: browseOffset + browseLimit,
            })
          "
        >
          Next
        </button>
      </div>
    </div>
  </div>
</template>
