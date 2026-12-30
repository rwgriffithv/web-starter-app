import { ref, toValue, watch, type MaybeRefOrGetter } from "vue";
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
    if (pending.value) return;
    pending.value = true;
    error.value = null;
    try {
      const result = await listPickerTags({
        offset: nextOffset,
        limit: page.value.limit,
        ...(nextQuery === "" ? {} : { q: nextQuery }),
      });
      page.value = {
        items: result.items,
        total: result.total,
        limit: result.limit,
        offset: result.offset,
      };
      unavailable.value = false;
    } catch (caught) {
      error.value = mediaActionErrorText(caught, "Could not load tags. Try again.");
    } finally {
      pending.value = false;
    }
  }

  return { page, query, pending, error, unavailable, load };
}
