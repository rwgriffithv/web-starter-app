import { computed, inject, onMounted, provide, ref, watch, type InjectionKey, type Ref } from "vue";
import { useAuthStore } from "@/features/auth/store";
import { fetchMessagesLayout } from "./api";
import { errorCode, isAbortError } from "./errors";
import type { ModerationStatus } from "./types";

export interface MessagesLayoutState {
  configured: Ref<boolean>;
  loaded: Ref<boolean>;
  moderationStatus: Ref<ModerationStatus | null>;
  layoutError: Ref<string | null>;
  ready: Ref<boolean>;
  load: () => Promise<void>;
}

const messagesLayoutKey: InjectionKey<MessagesLayoutState> = Symbol("messagesLayout");

export function provideMessagesLayout(state: MessagesLayoutState): void {
  provide(messagesLayoutKey, state);
}

export function useMessagesLayoutState(): MessagesLayoutState {
  return inject(messagesLayoutKey) ?? useMessagesLayout();
}

/**
 * Shared per-view layout read: fetches `/api/messages/layout` only for an
 * authenticated viewer and never calls protected endpoints while signed out.
 */
export function useMessagesLayout(): MessagesLayoutState {
  const auth = useAuthStore();
  const configured = ref(true);
  const loaded = ref(false);
  const moderationStatus = ref<ModerationStatus | null>(null);
  const layoutError = ref<string | null>(null);
  let generation = 0;

  const ready = computed(() => auth.user !== null && loaded.value && configured.value);

  async function load(): Promise<void> {
    const current = ++generation;
    if (!auth.user) {
      configured.value = true;
      loaded.value = true;
      moderationStatus.value = null;
      layoutError.value = null;
      return;
    }
    loaded.value = false;
    try {
      const data = await fetchMessagesLayout();
      if (current !== generation) return;
      configured.value = data.configured;
      moderationStatus.value = data.moderationStatus;
      layoutError.value = null;
    } catch (error) {
      if (current !== generation || isAbortError(error)) return;
      const code = errorCode(error);
      configured.value = !(code === "not_configured" || code === "message_not_configured");
      moderationStatus.value = null;
      layoutError.value = null;
    } finally {
      if (current === generation) loaded.value = true;
    }
  }

  onMounted(() => {
    void load();
  });

  watch(
    () => auth.user?.sub ?? null,
    () => {
      void load();
    },
  );

  return { configured, loaded, moderationStatus, layoutError, ready, load };
}

export function queryValue(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw) && raw.length === 1 && typeof raw[0] === "string") return raw[0];
  return undefined;
}

export function queryRaw(raw: unknown): string | string[] | undefined {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    if (raw.every((value): value is string => typeof value === "string")) return raw;
    return "__invalid__";
  }
  return undefined;
}

export function useAbortLoad(): {
  nextSignal: () => AbortSignal;
  cancel: () => void;
} {
  let current: AbortController | null = null;
  return {
    nextSignal(): AbortSignal {
      current?.abort();
      current = new AbortController();
      return current.signal;
    },
    cancel(): void {
      current?.abort();
      current = null;
    },
  };
}
