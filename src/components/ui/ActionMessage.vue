<script setup lang="ts">
import type { ActionState } from "@/lib/action-state";

const props = withDefaults(
  defineProps<{
    state?: ActionState | null;
    pending?: boolean;
    pendingText?: string;
    successText?: string;
  }>(),
  {
    state: null,
    pending: false,
    pendingText: "Working…",
    successText: "",
  },
);
</script>

<template>
  <p v-if="props.pending" class="action-pending" role="status">{{ props.pendingText }}</p>
  <p v-else-if="props.state && !props.state.success" class="action-error" role="alert">
    {{ props.state.error }}
  </p>
  <p v-else-if="props.state?.success && props.successText" class="action-success" role="status">
    {{ props.successText }}
  </p>
</template>

<style scoped>
.action-pending,
.action-success,
.action-error {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.action-pending {
  color: var(--color-muted);
}

.action-success {
  color: var(--color-success);
}

.action-error {
  color: var(--color-error);
}
</style>
