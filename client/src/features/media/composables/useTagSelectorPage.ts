import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import type { MediaTagPageView, MediaTagView } from "@/lib/media-admin-types";
import { fetchLibraryTagPage } from "../api";
import { mediaActionErrorText } from "../errors";

export interface TagSelectorPageOptions {
  initialTags: MaybeRefOrGetter<MediaTagView[]>;
  initialTotal: MaybeRefOrGetter<number>;
  initialLimit?: MaybeRefOrGetter<number>;
  unavailable?: MaybeRefOrGetter<boolean>;
  onPageError: (message: string | null) => void;
  onTagsLoaded?: (page: MediaTagPageView) => void;
}

export function useTagSelectorPage(options: TagSelectorPageOptions) {
  const limit = computed(() => toValue(options.initialLimit) ?? 20);
  const tags = ref<MediaTagView[]>([...toValue(options.initialTags)]);
  const total = ref<number>(toValue(options.initialTotal));
  const offset = ref(0);
  const queryInput = ref("");
  const pending = ref(false);
  const listUnavailable = ref(Boolean(toValue(options.unavailable)));
  let controller: AbortController | null = null;
  let generation = 0;

  const initialSnapshot = computed(() => ({
    tags: toValue(options.initialTags),
    total: toValue(options.initialTotal),
    limit: toValue(options.initialLimit) ?? 20,
    unavailable: Boolean(toValue(options.unavailable)),
  }));

  watch(initialSnapshot, (snapshot) => {
    tags.value = [...snapshot.tags];
    total.value = snapshot.total;
    offset.value = 0;
    queryInput.value = "";
    listUnavailable.value = snapshot.unavailable;
  });

  async function load(query: string, nextOffset: number): Promise<void> {
    const current = generation + 1;
    generation = current;
    controller?.abort();
    const nextController = new AbortController();
    controller = nextController;
    pending.value = true;
    options.onPageError(null);
    try {
      const page = await fetchLibraryTagPage(
        {
          offset: nextOffset,
          limit: limit.value,
          ...(query === "" ? {} : { q: query }),
        },
        nextController.signal,
      );
      if (current !== generation || nextController.signal.aborted) return;
      tags.value = page.items;
      total.value = page.total;
      offset.value = page.offset;
      listUnavailable.value = false;
      options.onTagsLoaded?.(page);
    } catch (error) {
      if (current !== generation || nextController.signal.aborted) return;
      options.onPageError(mediaActionErrorText(error, "Could not load tags."));
    } finally {
      if (current === generation) {
        pending.value = false;
        if (controller === nextController) controller = null;
      }
    }
  }

  onScopeDispose(() => {
    generation += 1;
    controller?.abort();
    controller = null;
  });

  return {
    tags,
    total,
    limit,
    offset,
    queryInput,
    setQueryInput(value: string): void {
      queryInput.value = value;
    },
    pending,
    listUnavailable,
    load,
  };
}
