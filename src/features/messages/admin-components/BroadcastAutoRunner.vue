<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { advanceAdminBroadcast } from "../admin-api";

const props = defineProps<{
  broadcastId: string;
  status: string;
  ownsCurrent: boolean;
}>();
const emit = defineEmits<{ refresh: [] }>();

const runningBroadcastIds = new Set<string>();
const RUNNER_MAX_ITERATIONS = 100;
const RUNNER_BACKOFF_MS = 250;

const notice = ref("");

let stopRunner: (() => void) | null = null;

function startRunner(): void {
  stopRunner?.();
  stopRunner = null;
  if (!props.ownsCurrent || props.status !== "scanning") return;
  if (runningBroadcastIds.has(props.broadcastId)) return;

  const broadcastId = props.broadcastId;
  runningBroadcastIds.add(broadcastId);
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let iterations = 0;
  let unchangedProgress = 0;
  let lastProgressKey = "";

  const release = (): void => {
    if (runningBroadcastIds.has(broadcastId)) runningBroadcastIds.delete(broadcastId);
  };
  const cleanup = (): void => {
    cancelled = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    release();
  };
  stopRunner = cleanup;

  async function tick(): Promise<void> {
    if (cancelled) return;
    if (iterations >= RUNNER_MAX_ITERATIONS) {
      notice.value = "Broadcast runner paused at its iteration limit; reload or continue manually.";
      release();
      return;
    }
    iterations += 1;
    let result;
    try {
      result = await advanceAdminBroadcast(broadcastId);
    } catch {
      if (!cancelled) {
        notice.value = "The broadcast runner stopped after a network error; reload to retry.";
        release();
      }
      return;
    }
    if (cancelled) {
      release();
      return;
    }
    if (!result.success) {
      notice.value = result.error ?? "The broadcast action could not be completed.";
      release();
      emit("refresh");
      return;
    }
    if (result.error) {
      notice.value = result.error;
      release();
      emit("refresh");
      return;
    }
    if (result.progress) {
      const key = `${result.progress.entryCount}:${result.progress.eligibleCount}`;
      if (key === lastProgressKey) {
        unchangedProgress += 1;
      } else {
        unchangedProgress = 0;
        lastProgressKey = key;
      }
      if (unchangedProgress >= 2) {
        notice.value =
          "Broadcast runner paused after two calls with unchanged progress; reload to retry.";
        release();
        return;
      }
    }
    emit("refresh");
    if (result.continue === true && result.status === "scanning") {
      notice.value =
        result.message ?? `Scanning... ${result.progress?.entryCount ?? 0} recipient(s) staged.`;
      timer = setTimeout(() => {
        void tick();
      }, RUNNER_BACKOFF_MS);
      return;
    }
    notice.value = result.message ?? "";
    release();
  }

  void tick();
}

watch(
  () => [props.broadcastId, props.status, props.ownsCurrent] as const,
  () => {
    notice.value = "";
    startRunner();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  stopRunner?.();
  stopRunner = null;
});
</script>

<template>
  <p v-if="ownsCurrent && status === 'scanning'" class="message-status" aria-live="polite">
    {{ notice || "Broadcast runner is scanning auth users in bounded windows..." }}
  </p>
</template>
