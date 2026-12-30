<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { describeAuthError } from "../api";

const props = withDefaults(
  defineProps<{
    action: () => Promise<void>;
    label?: string;
    pendingLabel?: string;
  }>(),
  { label: "Revoke", pendingLabel: "Revoking…" },
);
const emit = defineEmits<{ done: [] }>();

const pending = ref(false);
const state = ref<ActionState | null>(null);

async function run(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    await props.action();
    state.value = { success: true };
    emit("done");
  } catch (caught) {
    const mapped = describeAuthError(caught, "");
    const message =
      mapped ||
      (caught instanceof Error && caught.message
        ? caught.message
        : "Failed to revoke the session.");
    state.value = { success: false, error: message };
  } finally {
    pending.value = false;
  }
}

function onClick(): void {
  void run();
}
</script>

<template>
  <form class="revoke-form" @submit.prevent="onClick">
    <button type="submit" class="btn btn-outline btn-sm" :disabled="pending">
      {{ pending ? pendingLabel : label }}
    </button>
    <ActionMessage :state="state" :pending="pending" :pending-text="pendingLabel" />
  </form>
</template>

<style scoped>
.revoke-form {
  display: inline;
}
</style>
