<script setup lang="ts">
import { ref } from "vue";
import { abandonAdminBroadcast } from "../admin-api";
import { UNRECOGNIZED_MESSAGE, type BroadcastActionOutcome } from "../admin-types";

const props = withDefaults(
  defineProps<{ broadcastId: string; confirm?: (message: string) => boolean }>(),
  {
    confirm: (message: string) => window.confirm(message),
  },
);
const emit = defineEmits<{ updated: [] }>();

const state = ref<BroadcastActionOutcome | null>(null);
const pending = ref(false);

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  if (
    !props.confirm(
      "Abandon this broadcast? It will not send or resume and cleanup will retry before the next broadcast.",
    )
  ) {
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const result = await abandonAdminBroadcast(props.broadcastId);
    state.value = result;
    emit("updated");
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="onSubmit">
    <input type="hidden" name="broadcastId" :value="broadcastId" />
    <button type="submit" class="btn btn-outline" :disabled="pending">
      {{ pending ? "Abandoning..." : "Abandon broadcast" }}
    </button>
    <p class="message-status" aria-live="polite">
      {{ pending ? "Abandoning broadcast..." : (state?.error ?? state?.message ?? "") }}
    </p>
  </form>
</template>
