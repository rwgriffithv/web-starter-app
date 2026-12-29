<script setup lang="ts">
import { ref } from "vue";
import ActionMessage, { type ActionState } from "@/components/ui/ActionMessage.vue";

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
    const message =
      caught && typeof caught === "object" && "code" in caught && typeof caught.code === "string"
        ? caught.code
        : "Failed to revoke the session.";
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
    <button type="submit" class="btn btn-outline" :disabled="pending">
      {{ pending ? pendingLabel : label }}
    </button>
    <ActionMessage :state="state" />
  </form>
</template>

<style scoped>
.revoke-form {
  display: inline;
}
</style>
