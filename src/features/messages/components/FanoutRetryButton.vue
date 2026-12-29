<script setup lang="ts">
import { computed, ref } from "vue";
import { retryFanout } from "../api";
import { displayError } from "../errors";

const props = withDefaults(
  defineProps<{
    messageId: string;
    label?: string;
  }>(),
  { label: "Retry fan-out" },
);

const emit = defineEmits<{ retried: [] }>();
const pending = ref(false);
const error = ref<string | null>(null);
const message = ref<string | null>(null);

const statusText = computed(() => {
  if (pending.value) return "Queueing retry...";
  return error.value ?? message.value ?? "";
});

async function retry(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  message.value = null;
  try {
    const result = await retryFanout(props.messageId);
    if (result.error) {
      error.value = result.error;
      return;
    }
    message.value = result.message ?? "Retry queued.";
    emit("retried");
  } catch (caught) {
    error.value = displayError(caught);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-inline-form" @submit.prevent="retry">
    <input type="hidden" name="messageId" :value="messageId" />
    <button type="submit" class="btn btn-outline" :disabled="pending">
      {{ pending ? "Retrying..." : label }}
    </button>
    <p class="message-status" aria-live="polite">{{ statusText }}</p>
  </form>
</template>
