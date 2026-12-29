<script setup lang="ts">
import { computed, useId } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import type { MediaPickerTagPage } from "@/lib/media-admin-types";
import { usePickerTagPage } from "../composables/usePickerTagPage";

const props = withDefaults(
  defineProps<{
    initialTags: MediaPickerTagPage | null | undefined;
    initialTagsUnavailable?: boolean;
    selectedTagIds: string[];
    label: string;
    legend: string;
    disabled?: boolean;
  }>(),
  {
    initialTagsUnavailable: false,
    disabled: false,
  },
);

const emit = defineEmits<{ toggle: [tagId: string] }>();

const id = useId();
const { page, query, pending, error, unavailable, load } = usePickerTagPage(
  props.initialTags,
  props.initialTagsUnavailable,
);
const feedbackState = computed<ActionState | null>(() =>
  error.value === null ? null : { success: false, error: error.value },
);
</script>

<template>
  <fieldset class="media-picker-tags" :aria-label="props.legend">
    <legend>{{ props.legend }}</legend>
    <p class="media-tag-help">
      Selected tags apply to the new library entry; the background target itself is written without
      tags.
    </p>
    <form class="media-tag-search" @submit.prevent="load(query, 0)">
      <div class="form-field media-filter-field">
        <label :for="`${id}-search`">Search {{ props.label }} tags</label>
        <input
          :id="`${id}-search`"
          v-model="query"
          type="search"
          :disabled="pending"
          :aria-label="`Search tags for new ${props.label} upload`"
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
        <label class="media-tag-checkbox">
          <input
            type="checkbox"
            :checked="props.selectedTagIds.includes(tag.id)"
            :disabled="props.disabled || pending"
            :aria-label="`Tag ${tag.name} for new ${props.label} upload`"
            @change="emit('toggle', tag.id)"
          />
          <span>{{ tag.name }}</span>
          <span class="media-tag-count">{{ tag.referenceCount }} namespace-wide</span>
        </label>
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
