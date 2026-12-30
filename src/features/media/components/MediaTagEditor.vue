<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import {
  MEDIA_TAG_PAGE_SIZE,
  type MediaTagPageView,
  type MediaTagView,
} from "@/lib/media-admin-types";
import { createLibraryTag, deleteLibraryTag, fetchLibraryTagPage, renameLibraryTag } from "../api";
import { mediaActionErrorText } from "../errors";
import MediaTagRow from "./MediaTagRow.vue";

const props = withDefaults(
  defineProps<{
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

const emit = defineEmits<{ changed: [] }>();

const tags = ref<MediaTagView[]>([...props.initialTags]);
const total = ref(props.initialTotal);
const limit = ref(props.initialLimit);
const offset = ref(0);
const appliedQuery = ref("");
const queryInput = ref("");
const newName = ref("");
const pending = ref(false);
const error = ref<string | null>(null);
const notice = ref<string | null>(null);
const listUnavailable = ref(props.unavailable);
const feedbackState = computed<ActionState | null>(() => {
  if (error.value !== null) return { success: false, error: error.value };
  if (notice.value !== null) return { success: true };
  return null;
});

watch(
  () => [props.initialTags, props.initialTotal, props.initialLimit, props.unavailable] as const,
  ([nextTags, nextTotal, nextLimit, nextUnavailable]) => {
    tags.value = [...nextTags];
    total.value = nextTotal;
    limit.value = nextLimit;
    offset.value = 0;
    appliedQuery.value = "";
    queryInput.value = "";
    listUnavailable.value = nextUnavailable;
  },
);

function rangeLabel(pageOffset: number, count: number, pageTotal: number): string {
  if (pageTotal === 0) return "Showing 0 of 0 tags";
  if (count === 0) return `Showing 0 of ${pageTotal} tags`;
  return `Showing ${pageOffset + 1}–${pageOffset + count} of ${pageTotal} tags`;
}

function applyPage(page: MediaTagPageView, query: string): void {
  tags.value = page.items;
  total.value = page.total;
  limit.value = page.limit;
  offset.value = page.offset;
  appliedQuery.value = query;
}

async function fetchPage(query: string, nextOffset: number): Promise<MediaTagPageView | null> {
  let requestOffset = nextOffset;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const page = await fetchLibraryTagPage({
        offset: requestOffset,
        limit: limit.value,
        ...(query === "" ? {} : { q: query }),
      });
      if (page.offset > 0 && page.items.length === 0) {
        const lastOffset =
          page.total === 0 ? 0 : Math.floor((page.total - 1) / page.limit) * page.limit;
        if (lastOffset !== requestOffset) {
          requestOffset = lastOffset;
          continue;
        }
      }
      listUnavailable.value = false;
      return page;
    } catch (caught) {
      error.value = mediaActionErrorText(
        caught,
        "The tag request could not be completed. Try again.",
      );
      return null;
    }
  }
  return null;
}

async function runListChange(
  query: string,
  nextOffset: number,
  successNotice?: string,
): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  notice.value = null;
  try {
    const page = await fetchPage(query, nextOffset);
    if (page) {
      applyPage(page, query);
      if (successNotice) notice.value = successNotice;
    }
  } finally {
    pending.value = false;
  }
}

async function handleCreate(): Promise<void> {
  if (pending.value) return;
  if (newName.value.length === 0) {
    error.value = "Enter a tag name.";
    return;
  }
  pending.value = true;
  error.value = null;
  notice.value = null;
  try {
    await createLibraryTag(newName.value);
    newName.value = "";
    const page = await fetchPage(appliedQuery.value, 0);
    if (page) applyPage(page, appliedQuery.value);
    notice.value = "Tag ready.";
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to create the tag.");
  } finally {
    pending.value = false;
  }
}

async function handleRename(tagId: string, name: string): Promise<void> {
  if (pending.value) return;
  if (name.length === 0) {
    error.value = "Enter a tag name.";
    return;
  }
  pending.value = true;
  error.value = null;
  notice.value = null;
  try {
    await renameLibraryTag(tagId, name);
    const page = await fetchPage(appliedQuery.value, offset.value);
    if (page) applyPage(page, appliedQuery.value);
    notice.value = "Tag renamed.";
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to rename the tag.");
  } finally {
    pending.value = false;
  }
}

async function handleDelete(tag: MediaTagView): Promise<void> {
  if (pending.value) return;
  if (
    !window.confirm(
      `Delete tag "${tag.name}"? It will be removed from every reference; the references themselves stay.`,
    )
  ) {
    return;
  }
  pending.value = true;
  error.value = null;
  notice.value = null;
  try {
    await deleteLibraryTag(tag.id);
    const nextOffset =
      tags.value.length === 1 && offset.value > 0
        ? Math.max(0, offset.value - limit.value)
        : offset.value;
    const page = await fetchPage(appliedQuery.value, nextOffset);
    if (page) applyPage(page, appliedQuery.value);
    notice.value = "Tag deleted.";
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to delete the tag.");
  } finally {
    pending.value = false;
  }
}

function clearSearch(): void {
  queryInput.value = "";
  void runListChange("", 0);
}
</script>

<template>
  <section class="media-tag-panel" aria-labelledby="media-tags-heading">
    <h3 id="media-tags-heading">Tags</h3>
    <p class="media-tag-help">
      Tags belong to references, never to assets. Counts include live references across both Public
      and Private library tabs in this namespace. Creating a tag with an existing normalized name
      reuses that tag.
    </p>

    <form class="media-tag-create" @submit.prevent="handleCreate">
      <div class="form-field media-filter-field">
        <label for="media-tag-create-input">New tag name</label>
        <input id="media-tag-create-input" v-model="newName" type="text" :disabled="pending" />
      </div>
      <button type="submit" class="btn btn-outline" :disabled="pending">Create tag</button>
    </form>

    <form class="media-tag-search" @submit.prevent="runListChange(queryInput, 0)">
      <div class="form-field media-filter-field">
        <label for="media-tag-search-input">Search tags</label>
        <input id="media-tag-search-input" v-model="queryInput" type="search" :disabled="pending" />
      </div>
      <button type="submit" class="btn btn-outline" :disabled="pending">Search</button>
      <button
        v-if="appliedQuery !== ''"
        type="button"
        class="btn btn-outline"
        :disabled="pending"
        @click="clearSearch"
      >
        Clear search
      </button>
    </form>

    <ActionMessage
      :state="feedbackState"
      :pending="pending"
      pending-text="Updating tags..."
      :success-text="notice ?? ''"
    />

    <div v-if="listUnavailable && tags.length === 0" class="media-tag-unavailable" role="status">
      <p>Tags are unavailable right now.</p>
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending"
        @click="runListChange(appliedQuery, offset)"
      >
        Retry loading tags
      </button>
    </div>
    <p v-else-if="tags.length === 0" class="media-tag-empty">
      {{ appliedQuery === "" ? "No tags yet." : "No tags match that search." }}
    </p>
    <ul v-else class="media-tag-list">
      <MediaTagRow
        v-for="tag in tags"
        :key="`${tag.id}:${tag.name}`"
        :tag="tag"
        :pending="pending"
        @rename="handleRename"
        @delete="handleDelete"
      />
    </ul>

    <div class="media-tag-pagination">
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending || offset === 0"
        @click="runListChange(appliedQuery, Math.max(0, offset - limit))"
      >
        Previous tags
      </button>
      <span class="media-tag-range">{{ rangeLabel(offset, tags.length, total) }}</span>
      <button
        type="button"
        class="btn btn-outline"
        :disabled="pending || offset + limit >= total"
        @click="runListChange(appliedQuery, offset + limit)"
      >
        Next tags
      </button>
    </div>
  </section>
</template>
