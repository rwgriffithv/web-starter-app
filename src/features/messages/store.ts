import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { useAuthStore } from "@/features/auth/store";
import { fetchMessagesLayout } from "./api";
import { errorCode, isAbortError } from "./errors";
import type { ModerationStatus } from "./types";

export const useMessagesLayoutStore = defineStore("messages-layout", () => {
  const auth = useAuthStore();
  const configured = ref(true);
  const loaded = ref(false);
  const moderationStatus = ref<ModerationStatus | null>(null);
  const layoutError = ref<string | null>(null);
  let controller: AbortController | null = null;
  let generation = 0;

  const ready = computed(() => auth.user !== null && loaded.value && configured.value);

  async function load(): Promise<void> {
    const current = ++generation;
    controller?.abort();
    controller = null;
    if (!auth.user) {
      configured.value = true;
      loaded.value = true;
      moderationStatus.value = null;
      layoutError.value = null;
      return;
    }
    const nextController = new AbortController();
    controller = nextController;
    loaded.value = false;
    try {
      const data = await fetchMessagesLayout(nextController.signal);
      if (current !== generation || nextController.signal.aborted) return;
      configured.value = data.configured;
      moderationStatus.value = data.moderationStatus;
      layoutError.value = null;
    } catch (error) {
      if (current !== generation || nextController.signal.aborted || isAbortError(error)) return;
      const code = errorCode(error);
      configured.value = !(code === "not_configured" || code === "message_not_configured");
      moderationStatus.value = null;
      layoutError.value = null;
    } finally {
      if (current === generation) {
        loaded.value = true;
        if (controller === nextController) controller = null;
      }
    }
  }

  function reset(): void {
    generation += 1;
    controller?.abort();
    controller = null;
    configured.value = true;
    loaded.value = false;
    moderationStatus.value = null;
    layoutError.value = null;
  }

  return { configured, loaded, moderationStatus, layoutError, ready, load, reset };
});
