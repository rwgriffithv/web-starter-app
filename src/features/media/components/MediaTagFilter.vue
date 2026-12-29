<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { MEDIA_TAG_PAGE_SIZE, type MediaTagView } from "@/lib/media-admin-types";
import type { MediaVisibility } from "@/lib/media-manifest";
import { useTagSelectorPage } from "../composables/useTagSelectorPage";
import { libraryClearTagHref, libraryHref } from "../params";

const props = withDefaults(
  defineProps<{
    visibility: MediaVisibility;
    q: string;
    selectedTagId: string;
    initialTags: MediaTagView[];
    initialTotal: number;
    initialLimit?: number;
    unavailable?: boolean;
  }>(),
  {
    initialLimit: MEDIA_TAG_PAGE_SIZE,
    unavailable: false,
  },
);

const router = useRouter();
const error = ref<string | null>(null);
const { tags, total, limit, offset, queryInput, setQueryInput, pending, listUnavailable, load } =
  useTagSelectorPage({
    initialTags: () => props.initialTags,
    initialTotal: () => props.initialTotal,
    initialLimit: () => props.initialLimit,
    unavailable: () => props.unavailable,
    onPageError: (message) => {
      error.value = message;
    },
  });

function countLabel(count: number): string {
  return `${count} namespace-wide reference${count === 1 ? "" : "s"}`;
}

function rangeLabel(offset: number, count: number, total: number): string {
  if (total === 0) return "Showing 0 of 0 tags";
  if (count === 0) return `Showing 0 of ${total} tags`;
  return `Showing ${offset + 1}–${offset + count} of ${total} tags`;
}

function chooseTag(tagId: string): void {
  void router.push(
    libraryHref({ visibility: props.visibility, q: props.q, tag: tagId, offset: 0 }),
  );
}

function clearTag(): void {
  void router.push(
    libraryClearTagHref({
      visibility: props.visibility,
      q: props.q,
      tag: props.selectedTagId,
      offset: 0,
    }),
  );
}
</script>

<template>
  <fieldset class="media-tag-filter" aria-label="Filter library by tag">
    <legend>Filter by tag</legend>
    <form class="media-tag-search" @submit.prevent="load(queryInput, 0)">
      <label for="tag-filter-search">Search filter tags</label>
      <input
        id="tag-filter-search"
        v-model="queryInput"
        type="search"
        :disabled="pending"
        aria-label="Search filter tags"
      />
      <button type="submit" class="btn btn-outline" :disabled="pending">Search tags</button>
      <button
        v-if="props.selectedTagId !== ''"
        type="button"
        class="btn btn-outline"
        :disabled="pending"
        @click="clearTag"
      >
        Clear tag filter
      </button>
    </form>
    <p v-if="error" class="media-tag-error" role="alert">{{ error }}</p>
    <div v-if="listUnavailable && tags.length === 0" class="media-tag-unavailable" role="status">
      <p>Tag options are unavailable right now.</p>
      <button type="button" class="btn btn-outline" :disabled="pending" @click="load('', offset)">
        Retry loading tags
      </button>
    </div>
    <p v-else-if="tags.length === 0" class="media-tag-empty">No tags available to filter.</p>
    <ul v-else class="media-tag-options">
      <li v-for="tag in tags" :key="tag.id">
        <button
          type="button"
          class="media-tag-option"
          :aria-pressed="tag.id === props.selectedTagId"
          :disabled="pending"
          @click="chooseTag(tag.id)"
        >
          <span>{{ tag.name }}</span>
          <span class="media-tag-count">{{ countLabel(tag.referenceCount) }}</span>
        </button>
      </li>
    </ul>
    <div class="media-tag-pagination">
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending || offset === 0"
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
        :disabled="pending || offset + limit >= total"
        @click="load(queryInput, offset + limit)"
      >
        Next tags
      </button>
    </div>
  </fieldset>
</template>
