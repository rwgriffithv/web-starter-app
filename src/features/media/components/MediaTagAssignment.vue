<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import {
  MEDIA_TAG_PAGE_SIZE,
  type MediaReferenceTagView,
  type MediaTagView,
} from "@/lib/media-admin-types";
import { setLibraryItemTags } from "../api";
import { useTagSelectorPage } from "../composables/useTagSelectorPage";
import { mediaActionErrorText } from "../errors";

const props = withDefaults(
  defineProps<{
    mediaId: string;
    label: string;
    assignedTags: MediaReferenceTagView[];
    initialTags: MediaTagView[];
    initialTotal: number;
    initialLimit?: number | undefined;
  }>(),
  {
    initialLimit: MEDIA_TAG_PAGE_SIZE,
  },
);

const emit = defineEmits<{ changed: [] }>();

const savedTags = ref<MediaReferenceTagView[]>([...props.assignedTags]);
const open = ref(false);
const selectedIds = ref<string[]>(props.assignedTags.map((tag) => tag.id));
const pending = ref(false);
const error = ref<string | null>(null);

watch(
  () => props.assignedTags,
  (next) => {
    savedTags.value = [...next];
    selectedIds.value = next.map((tag) => tag.id);
  },
);

const {
  tags,
  total,
  limit,
  offset,
  queryInput,
  setQueryInput,
  pending: selectorPending,
  listUnavailable,
  load,
} = useTagSelectorPage({
  initialTags: () => props.initialTags,
  initialTotal: () => props.initialTotal,
  initialLimit: () => props.initialLimit,
  onPageError: (message) => {
    error.value = message;
  },
});
const feedbackState = computed<ActionState | null>(() =>
  error.value === null ? null : { success: false, error: error.value },
);

function countLabel(count: number): string {
  return `${count} namespace-wide reference${count === 1 ? "" : "s"}`;
}

function rangeLabel(offset: number, count: number, total: number): string {
  if (total === 0) return "Showing 0 of 0 tags";
  if (count === 0) return `Showing 0 of ${total} tags`;
  return `Showing ${offset + 1}–${offset + count} of ${total} tags`;
}

function toggleTag(tagId: string): void {
  selectedIds.value = selectedIds.value.includes(tagId)
    ? selectedIds.value.filter((id) => id !== tagId)
    : [...selectedIds.value, tagId];
}

function toggleOpen(): void {
  if (!open.value) selectedIds.value = savedTags.value.map((tag) => tag.id);
  open.value = !open.value;
  error.value = null;
}

function cancel(): void {
  selectedIds.value = savedTags.value.map((tag) => tag.id);
  open.value = false;
  error.value = null;
}

async function save(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  try {
    const tags = await setLibraryItemTags(props.mediaId, selectedIds.value);
    savedTags.value = tags;
    selectedIds.value = tags.map((tag) => tag.id);
    open.value = false;
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to update the library item tags.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="media-tag-assignment">
    <p v-if="savedTags.length === 0" class="media-tag-empty">No tags</p>
    <ul v-else class="media-tag-list media-tag-assigned" :aria-label="`Tags for ${props.label}`">
      <li v-for="tag in savedTags" :key="tag.id" class="media-tag-chip">{{ tag.name }}</li>
    </ul>
    <button
      type="button"
      class="btn btn-outline"
      :aria-expanded="open"
      :aria-label="`Edit tags for ${props.label}`"
      :disabled="pending"
      @click="toggleOpen"
    >
      {{ open ? "Close tags" : "Edit tags" }}
    </button>
    <div
      v-if="open"
      class="media-tag-selector"
      role="group"
      :aria-label="`Choose tags for ${props.label}`"
    >
      <form class="media-tag-search" @submit.prevent="load(queryInput, 0)">
        <div class="form-field media-filter-field">
          <label :for="`tag-assignment-search-${props.mediaId}`">Search tags</label>
          <input
            :id="`tag-assignment-search-${props.mediaId}`"
            v-model="queryInput"
            type="search"
            :disabled="pending || selectorPending"
            :aria-label="`Search tags for ${props.label}`"
          />
        </div>
        <button type="submit" class="btn btn-outline" :disabled="pending || selectorPending">
          Search
        </button>
      </form>
      <ActionMessage :state="feedbackState" :pending="pending" pending-text="Saving tags..." />
      <div v-if="listUnavailable && tags.length === 0" class="media-tag-unavailable" role="status">
        <p>Tag options are unavailable right now.</p>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="pending || selectorPending"
          @click="load('', offset)"
        >
          Retry loading tags
        </button>
      </div>
      <p v-else-if="tags.length === 0" class="media-tag-empty">No tags available to assign.</p>
      <ul v-else class="media-tag-options">
        <li v-for="tag in tags" :key="tag.id">
          <label class="media-tag-checkbox">
            <input
              type="checkbox"
              :checked="selectedIds.includes(tag.id)"
              :disabled="pending || selectorPending"
              :aria-label="`Assign tag ${tag.name}`"
              @change="toggleTag(tag.id)"
            />
            <span>{{ tag.name }}</span>
            <span class="media-tag-count">{{ countLabel(tag.referenceCount) }}</span>
          </label>
        </li>
      </ul>
      <div class="media-tag-pagination">
        <button
          type="button"
          class="btn btn-outline"
          :disabled="pending || selectorPending || offset === 0"
          @click="load(queryInput, Math.max(0, offset - limit))"
        >
          Previous tags
        </button>
        <span class="media-tag-range">
          {{ rangeLabel(offset, tags.length, total) }}
        </span>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="pending || selectorPending || offset + limit >= total"
          @click="load(queryInput, offset + limit)"
        >
          Next tags
        </button>
      </div>
      <div class="form-actions">
        <button
          type="button"
          class="btn btn-outline"
          :disabled="pending || selectorPending"
          @click="save"
        >
          {{ pending ? "Saving..." : "Save tags" }}
        </button>
        <button type="button" class="btn btn-outline" :disabled="pending" @click="cancel">
          Cancel
        </button>
      </div>
    </div>
  </div>
</template>
