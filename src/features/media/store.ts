import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { buildBackgroundView } from "@/lib/background";
import type { BackgroundDeliveryView, MediaUrlScope } from "@/lib/media-delivery";
import { fetchAdminBackground } from "./api";
import type { MediaBackgroundRef } from "./types";

export const useAdminBackgroundStore = defineStore("admin-background", () => {
  const background = ref<MediaBackgroundRef | null>(null);
  let controller: AbortController | null = null;
  let generation = 0;

  const scope = computed<MediaUrlScope | null>(() => {
    const capability = background.value?.capability;
    if (!capability) return null;
    return { visibility: "private", capability };
  });

  const view = computed<BackgroundDeliveryView | null>(() => {
    const current = background.value;
    const currentScope = scope.value;
    if (!current || !currentScope) return null;
    return buildBackgroundView(current.manifest, current.mediaId, currentScope);
  });

  const poll = computed(() => {
    const current = background.value;
    const currentScope = scope.value;
    if (!current || !currentScope) return undefined;
    return { mediaId: current.mediaId, urlScope: currentScope };
  });

  async function load(): Promise<void> {
    const current = ++generation;
    controller?.abort();
    const nextController = new AbortController();
    controller = nextController;
    try {
      const next = await fetchAdminBackground(nextController.signal);
      if (current !== generation || nextController.signal.aborted) return;
      background.value = next;
    } catch {
      if (current !== generation || nextController.signal.aborted) return;
      background.value = null;
    } finally {
      if (current === generation && controller === nextController) controller = null;
    }
  }

  function reset(): void {
    generation += 1;
    controller?.abort();
    controller = null;
    background.value = null;
  }

  return { background, view, poll, load, reset };
});
