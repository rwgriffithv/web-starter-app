<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { revokeAdminModerationWarning } from "../admin-api";
import { REQUEST_REJECTED_MESSAGE, UNRECOGNIZED_MESSAGE } from "../admin-types";

const props = withDefaults(
  defineProps<{
    sub: string;
    warningId: string;
    confirm?: (message: string) => boolean;
  }>(),
  {
    confirm: (message: string) => window.confirm(message),
  },
);
const emit = defineEmits<{ revoked: [] }>();

const state = ref<ActionState | null>(null);
const pending = ref(false);

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  if (
    props.sub.length === 0 ||
    props.sub.length > 128 ||
    props.warningId.length === 0 ||
    props.warningId.length > 128
  ) {
    state.value = { success: false, error: REQUEST_REJECTED_MESSAGE };
    return;
  }
  const confirmed = props.confirm(
    "Revoke this moderation warning? It will no longer be shown as an active warning.",
  );
  if (!confirmed) return;
  pending.value = true;
  state.value = null;
  try {
    const result = await revokeAdminModerationWarning({
      sub: props.sub,
      warningId: props.warningId,
    });
    state.value = result;
    if (result.success) emit("revoked");
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="onSubmit">
    <input type="hidden" name="sub" :value="sub" />
    <input type="hidden" name="warningId" :value="warningId" />
    <button type="submit" class="btn btn-outline btn-sm" :disabled="pending">
      {{ pending ? "Revoking..." : "Revoke warning" }}
    </button>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Revoking warning..."
      success-text="Warning revoked."
    />
  </form>
</template>
