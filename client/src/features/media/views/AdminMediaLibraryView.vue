<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { ApiError } from "../api";
import PageHeader from "@/components/layout/PageHeader.vue";
import {
  MEDIA_LIBRARY_PAGE_SIZE,
  MEDIA_TAG_ID_PATTERN,
  MEDIA_TAG_PAGE_SIZE,
  type MediaTagPageView,
  type MediaTagView,
} from "@/lib/media-admin-types";
import type { MediaUrlScope } from "@/lib/media-delivery";
import LibraryUploader from "../components/LibraryUploader.vue";
import MediaLibraryGrid from "../components/MediaLibraryGrid.vue";
import MediaTagEditor from "../components/MediaTagEditor.vue";
import MediaTagFilter from "../components/MediaTagFilter.vue";
import { buildCardView, fetchAdminMediaLibrary, fetchLibraryTagPage } from "../api";
import { mediaActionErrorText } from "../errors";
import {
  libraryClearFiltersHref,
  libraryClearTagHref,
  libraryHref,
  libraryPageHref,
  libraryTabHref,
  parseLibraryUrlState,
} from "../params";
import type { AdminMediaLibraryData } from "../types";

const CARD_SIZES = "(max-width: 640px) 100vw, 14rem";
const EMPTY_TAGS: MediaTagView[] = [];

const route = useRoute();
const router = useRouter();

const state = computed(() => parseLibraryUrlState(route.query));

const data = ref<AdminMediaLibraryData | null>(null);
const loading = ref(true);
const listError = ref<string | null>(null);
const tagFilterUnavailable = ref(false);
const fallbackTagPage = ref<MediaTagPageView | null>(null);
const fallbackTagsUnavailable = ref(false);

let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;
let loadedKey: string | null = null;

const searchInput = ref(state.value.q);
watch(
  () => state.value.q,
  (next) => {
    searchInput.value = next;
  },
);

function queryKey(value: ReturnType<typeof parseLibraryUrlState>): string {
  return `${value.visibility}|${value.q}|${value.tag}|${value.offset}`;
}

async function loadFallbackTags(id: number, signal: AbortSignal): Promise<void> {
  try {
    const page = await fetchLibraryTagPage({ limit: MEDIA_TAG_PAGE_SIZE, offset: 0 }, signal);
    if (disposed || id !== requestId) return;
    fallbackTagPage.value = page;
    fallbackTagsUnavailable.value = false;
  } catch {
    if (disposed || id !== requestId) return;
    fallbackTagPage.value = null;
    fallbackTagsUnavailable.value = true;
  }
}

async function loadLibrary(): Promise<void> {
  const current = state.value;
  const key = queryKey(current);
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const currentController = new AbortController();
  controller = currentController;
  if (loadedKey !== key) {
    loadedKey = key;
    data.value = null;
    listError.value = null;
    tagFilterUnavailable.value = false;
  }
  loading.value = true;
  const malformedTag = current.tag !== "" && !MEDIA_TAG_ID_PATTERN.test(current.tag);
  try {
    const result = await fetchAdminMediaLibrary(
      {
        visibility: current.visibility,
        offset: current.offset,
        limit: MEDIA_LIBRARY_PAGE_SIZE,
        ...(current.q === "" ? {} : { q: current.q }),
        ...(current.tag === "" ? {} : { tag: current.tag }),
      },
      currentController.signal,
    );
    if (disposed || id !== requestId) return;
    data.value = result;
    listError.value = result.listError;
    tagFilterUnavailable.value = malformedTag || result.tagFilterUnavailable;
    if (result.tagPage !== null) {
      fallbackTagPage.value = null;
      fallbackTagsUnavailable.value = false;
    } else {
      await loadFallbackTags(id, currentController.signal);
    }
  } catch (caught) {
    if (disposed || id !== requestId) return;
    data.value = null;
    const code = caught instanceof ApiError ? caught.code : null;
    if (code === "invalid_query") {
      listError.value =
        "The search query is invalid. Use at most 128 characters without control characters.";
      tagFilterUnavailable.value = false;
    } else if (code === "invalid_tag_id" || malformedTag) {
      listError.value = null;
      tagFilterUnavailable.value = true;
    } else {
      listError.value = "The media library is unavailable right now. Try again shortly.";
      tagFilterUnavailable.value = false;
    }
    await loadFallbackTags(id, currentController.signal);
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

watch(
  () => [state.value.visibility, state.value.q, state.value.tag, state.value.offset] as const,
  () => {
    void loadLibrary();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});

function reload(): void {
  void loadLibrary();
}

function submitSearch(): void {
  void router.push(libraryHref({ ...state.value, q: searchInput.value, offset: 0 }));
}

const visibilityLabel = computed(() =>
  state.value.visibility === "public" ? "Public" : "Private",
);
const activeTag = computed(() => data.value?.activeTag ?? null);
const tagPage = computed<MediaTagPageView | null>(
  () => data.value?.tagPage ?? fallbackTagPage.value,
);
const tagsUnavailable = computed(
  () => data.value?.tagsUnavailable ?? fallbackTagsUnavailable.value,
);
const tagItems = computed<MediaTagView[]>(() => tagPage.value?.items ?? EMPTY_TAGS);
const tagTotal = computed(() => tagPage.value?.total ?? 0);
const tagLimit = computed(() => tagPage.value?.limit ?? MEDIA_TAG_PAGE_SIZE);

const page = computed(() => data.value?.page ?? null);
const items = computed(() => page.value?.items ?? []);
const total = computed(() => page.value?.total ?? 0);
const offset = computed(() => page.value?.offset ?? 0);
const limit = computed(() => page.value?.limit ?? MEDIA_LIBRARY_PAGE_SIZE);

const urlScope = computed<MediaUrlScope | null>(() => {
  if (state.value.visibility === "public") return { visibility: "public" };
  const capability = data.value?.capability ?? null;
  return capability === null ? null : { visibility: "private", capability };
});

const cards = computed(() => {
  const currentData = data.value;
  if (!currentData || !currentData.page) return [];
  const scope = urlScope.value;
  return currentData.page.items.map((item) =>
    buildCardView(item, currentData.manifests[item.mediaId] ?? null, scope, CARD_SIZES),
  );
});

const activeFilters = computed(() => state.value.q !== "" || activeTag.value !== null);
const pastEnd = computed(
  () =>
    data.value !== null &&
    listError.value === null &&
    page.value !== null &&
    page.value.items.length === 0 &&
    page.value.offset > 0,
);
const from = computed(() => (total.value === 0 ? 0 : offset.value + 1));
const to = computed(() => Math.min(total.value, offset.value + items.value.length));
const hasPrevious = computed(() => offset.value > 0);
const hasNext = computed(() => offset.value + limit.value < total.value);
const selectedTagReferenceLabel = computed(() => {
  const count = activeTag.value?.referenceCount ?? 0;
  return `${count} namespace-wide live reference${count === 1 ? "" : "s"}`;
});
</script>

<template>
  <PageHeader
    title="Media Library"
    description="Browse Public and Private library entries, upload with a bounded media_upload capability, search by filename or tag, and manage namespace-scoped tags."
  />
  <p class="media-library-back">
    <RouterLink to="/admin/media">← Back to media</RouterLink>
  </p>

  <nav class="media-library-tabs" aria-label="Library visibility">
    <RouterLink
      :to="libraryTabHref(state, 'private')"
      class="media-library-tab"
      :aria-current="state.visibility === 'private' ? 'page' : undefined"
    >
      Private
    </RouterLink>
    <RouterLink
      :to="libraryTabHref(state, 'public')"
      class="media-library-tab"
      :aria-current="state.visibility === 'public' ? 'page' : undefined"
    >
      Public
    </RouterLink>
  </nav>
  <p class="media-library-context">
    Active tab: <strong>{{ visibilityLabel }}</strong> library.
    {{
      state.visibility === "public"
        ? "Public cards use public delivery URLs and do not receive a private capability."
        : "Private cards share one short-lived media_read_namespace capability."
    }}
  </p>

  <form class="media-library-filters" @submit.prevent="submitSearch">
    <input v-if="state.visibility === 'public'" type="hidden" name="visibility" value="public" />
    <input v-if="state.tag !== ''" type="hidden" name="tag" :value="state.tag" />
    <div class="form-field media-filter-field">
      <label for="library-filename-search">Search filename</label>
      <input id="library-filename-search" v-model="searchInput" type="search" name="q" />
    </div>
    <button type="submit" class="btn btn-outline">Search</button>
    <RouterLink
      v-if="state.q !== '' || state.tag !== ''"
      :to="libraryClearFiltersHref(state)"
      class="btn btn-outline"
    >
      Clear filters
    </RouterLink>
  </form>

  <p
    v-if="state.tag !== '' && tagFilterUnavailable"
    class="media-library-filter-unavailable"
    role="alert"
  >
    The selected tag filter is unavailable or no longer exists.
    <RouterLink :to="libraryClearTagHref(state)">Clear tag filter</RouterLink>
  </p>
  <p v-if="state.tag !== '' && activeTag" class="media-library-active-tag">
    Active tag filter: <strong>{{ activeTag.name }}</strong> ({{ selectedTagReferenceLabel }})
    <RouterLink :to="libraryClearTagHref(state)">Clear tag filter</RouterLink>
  </p>

  <MediaTagFilter
    :visibility="state.visibility"
    :q="state.q"
    :selected-tag-id="state.tag"
    :initial-tags="tagItems"
    :initial-total="tagTotal"
    :initial-limit="tagLimit"
    :unavailable="tagsUnavailable"
  />

  <MediaTagEditor
    :initial-tags="tagItems"
    :initial-total="tagTotal"
    :initial-limit="tagLimit"
    :unavailable="tagsUnavailable"
    @changed="reload"
  />

  <section class="media-library-upload" aria-labelledby="media-library-upload-heading">
    <h2 id="media-library-upload-heading">Upload to {{ visibilityLabel }} library</h2>
    <p class="media-tag-help">
      Uploads mint a <code>media_upload</code> capability for this tab's visibility only; finalize
      verifies the immutable asset visibility and allowed library kinds.
    </p>
    <LibraryUploader
      :visibility="state.visibility"
      :max-parallel="data?.uploadMaxParallel ?? 3"
      :upload-timeout-ms="data?.uploadTimeoutMs ?? 600_000"
      @changed="reload"
    />
  </section>

  <p v-if="loading && data === null" class="admin-note" role="status">Loading library media…</p>

  <template v-if="!tagFilterUnavailable">
    <div v-if="listError" class="media-library-unavailable" role="alert">
      <p>{{ listError }}</p>
      <RouterLink v-if="state.q !== '' || state.tag !== ''" :to="libraryClearFiltersHref(state)">
        Clear filters
      </RouterLink>
    </div>
    <template v-else-if="data && page">
      <div v-if="pastEnd" class="media-library-empty">
        <p>No library entries are available at offset {{ offset }} (total {{ total }}).</p>
        <RouterLink :to="libraryHref({ ...state, offset: 0 })"> Back to first page </RouterLink>
      </div>
      <div v-else-if="items.length === 0" class="media-library-empty">
        <template v-if="activeFilters">
          <p>No matches for the active filters in the {{ visibilityLabel }} library.</p>
          <RouterLink :to="libraryClearFiltersHref(state)">Clear filters</RouterLink>
        </template>
        <p v-else-if="state.visibility === 'public'">
          No public library entries yet. Upload an image, video, or audio file above to add one for
          public targets.
        </p>
        <p v-else>
          No private library entries yet. Upload an image, video, or audio file above to add one for
          private targets.
        </p>
      </div>
      <MediaLibraryGrid
        v-else
        :cards="cards"
        :sizes="CARD_SIZES"
        :url-scope="urlScope"
        @changed="reload"
      />
      <nav class="media-library-pagination" aria-label="Library pagination">
        <RouterLink
          v-if="hasPrevious"
          :to="libraryPageHref(state, Math.max(0, offset - limit))"
          class="btn btn-outline"
        >
          Previous
        </RouterLink>
        <span v-else class="btn btn-outline" aria-disabled="true">Previous</span>
        <span class="media-library-range">
          Page offset {{ offset }} · Showing {{ from }}–{{ to }} of {{ total }}
          {{ visibilityLabel.toLowerCase() }} library entries
        </span>
        <RouterLink
          v-if="hasNext"
          :to="libraryPageHref(state, offset + limit)"
          class="btn btn-outline"
        >
          Next
        </RouterLink>
        <span v-else class="btn btn-outline" aria-disabled="true">Next</span>
      </nav>
    </template>
  </template>
</template>

<style scoped>
.media-library-back {
  margin-bottom: var(--space-4);
  font-size: var(--text-sm);
}
</style>
