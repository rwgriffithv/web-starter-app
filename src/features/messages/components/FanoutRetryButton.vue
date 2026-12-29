<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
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
const state = ref<ActionState | null>(null);
const successText = ref("");

async function retry(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  successText.value = "";
  try {
    const result = await retryFanout(props.messageId);
    if (result.error) {
      state.value = { success: false, error: result.error };
      return;
    }
    successText.value = result.message ?? "Retry queued.";
    state.value = { success: true };
    emit("retried");
  } catch (caught) {
    state.value = { success: false, error: displayError(caught) };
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
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Queueing retry..."
      :success-text="successText"
    />
  </form>
</template>
