<script setup lang="ts">
import { ref } from "vue";
import { advanceAdminBroadcast } from "../admin-api";
import { UNRECOGNIZED_MESSAGE, type BroadcastActionOutcome } from "../admin-types";

const props = defineProps<{ broadcastId: string }>();
const emit = defineEmits<{ updated: [] }>();

const state = ref<BroadcastActionOutcome | null>(null);
const pending = ref(false);

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    const result = await advanceAdminBroadcast(props.broadcastId);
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
    <button type="submit" class="btn btn-primary" :disabled="pending">
      {{ pending ? "Scanning..." : "Continue scanning manually" }}
    </button>
    <p class="message-status" aria-live="polite">
      {{
        pending
          ? "Scanning bounded auth window and staging the explicit audience..."
          : (state?.error ?? state?.message ?? "")
      }}
    </p>
  </form>
</template>
