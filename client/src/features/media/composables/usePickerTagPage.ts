import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from "vue";
import {
  MEDIA_PICKER_TAG_PAGE_SIZE,
  type MediaPickerTagOption,
  type MediaPickerTagPage,
} from "@/lib/media-admin-types";
import { listPickerTags } from "../api";
import { mediaActionErrorText } from "../errors";

export interface PickerTagPageState {
  items: MediaPickerTagOption[];
  total: number;
  limit: number;
  offset: number;
}

export function usePickerTagPage(
  initial: MaybeRefOrGetter<MediaPickerTagPage | null | undefined>,
  initiallyUnavailable: MaybeRefOrGetter<boolean>,
) {
  const page = ref<PickerTagPageState>({
    items: [...(toValue(initial)?.items ?? [])],
    total: toValue(initial)?.total ?? 0,
    limit: toValue(initial)?.limit ?? MEDIA_PICKER_TAG_PAGE_SIZE,
    offset: toValue(initial)?.offset ?? 0,
  });
  const query = ref("");
  const pending = ref(false);
  const error = ref<string | null>(null);
  const unavailable = ref(Boolean(toValue(initiallyUnavailable)));
  let controller: AbortController | null = null;
  let generation = 0;

  watch(
    () => [toValue(initial), toValue(initiallyUnavailable)] as const,
    ([next, nextUnavailable]) => {
      if (next !== null && next !== undefined) {
        page.value = {
          items: [...next.items],
          total: next.total,
          limit: next.limit,
          offset: next.offset,
        };
      }
      unavailable.value = Boolean(nextUnavailable);
    },
  );

  async function load(nextQuery: string, nextOffset: number): Promise<void> {
    const current = generation + 1;
    generation = current;
    controller?.abort();
    const nextController = new AbortController();
    controller = nextController;
    pending.value = true;
    error.value = null;
    try {
      const result = await listPickerTags(
        {
          offset: nextOffset,
          limit: page.value.limit,
          ...(nextQuery === "" ? {} : { q: nextQuery }),
        },
        nextController.signal,
      );
      if (current !== generation || nextController.signal.aborted) return;
      page.value = {
        items: result.items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
      };
      unavailable.value = false;
    } catch (caught) {
      if (current !== generation || nextController.signal.aborted) return;
      error.value = mediaActionErrorText(caught, "Could not load tags. Try again.");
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

  return { page, query, pending, error, unavailable, load };
}
