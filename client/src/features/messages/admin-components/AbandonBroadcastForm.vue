<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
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
const successText = computed(() => state.value?.message ?? "");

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
    <div class="form-actions">
      <button type="submit" class="btn btn-outline" :disabled="pending">
        {{ pending ? "Abandoning..." : "Abandon broadcast" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Abandoning broadcast..."
      :success-text="successText"
    />
  </form>
</template>
