<script setup lang="ts">
import { computed, onMounted, useId } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import type { MediaPickerTagPage } from "@/lib/media-admin-types";
import { usePickerTagPage } from "../composables/usePickerTagPage";

const props = withDefaults(
  defineProps<{
    initialTags: MediaPickerTagPage | null | undefined;
    initialTagsUnavailable?: boolean;
    selectedTagId: string;
    disabled?: boolean;
  }>(),
  {
    initialTagsUnavailable: false,
    disabled: false,
  },
);

const emit = defineEmits<{ select: [tagId: string, name: string] }>();

const id = useId();
const { page, query, pending, error, unavailable, load } = usePickerTagPage(
  () => props.initialTags,
  () => props.initialTagsUnavailable,
);
const feedbackState = computed<ActionState | null>(() =>
  error.value === null ? null : { success: false, error: error.value },
);

onMounted(() => {
  void load("", 0);
});
</script>

<template>
  <fieldset
    class="media-tag-filter"
    aria-label="Filter browse items by tag"
    :disabled="props.disabled || pending"
  >
    <legend>Tag filter</legend>
    <form class="media-tag-search" @submit.prevent="load(query, 0)">
      <div class="form-field media-filter-field">
        <label :for="`${id}-search`">Search browse tags</label>
        <input
          :id="`${id}-search`"
          v-model="query"
          type="search"
          :disabled="pending"
          aria-label="Search tags to filter browse"
        />
      </div>
      <button type="submit" class="btn btn-outline" :disabled="pending">Search tags</button>
    </form>
    <ActionMessage :state="feedbackState" :pending="pending" pending-text="Loading tags..." />
    <div v-if="unavailable && page.items.length === 0" class="media-tag-unavailable" role="status">
      <p>Tag options are unavailable right now.</p>
      <button type="button" class="btn btn-outline" :disabled="pending" @click="load('', 0)">
        Retry loading tags
      </button>
    </div>
    <p v-else-if="page.items.length === 0" class="media-tag-empty">No tags available.</p>
    <ul v-else class="media-tag-options">
      <li v-for="tag in page.items" :key="tag.id">
        <button
          type="button"
          class="media-tag-option"
          :aria-pressed="tag.id === props.selectedTagId"
          :disabled="pending || props.disabled"
          @click="emit('select', tag.id, tag.name)"
        >
          <span>{{ tag.name }}</span>
          <span class="media-tag-count">{{ tag.referenceCount }} namespace-wide</span>
        </button>
      </li>
    </ul>
    <div class="media-tag-pagination">
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending || page.offset === 0"
        @click="load(query, Math.max(0, page.offset - page.limit))"
      >
        Previous tags
      </button>
      <span class="media-tag-range">
        {{
          page.total === 0
            ? "Showing 0 of 0 tags"
            : `Showing ${page.offset + 1}–${Math.min(
                page.total,
                page.offset + page.items.length,
              )} of ${page.total} tags`
        }}
      </span>
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending || page.offset + page.limit >= page.total"
        @click="load(query, page.offset + page.limit)"
      >
        Next tags
      </button>
    </div>
  </fieldset>
</template>
