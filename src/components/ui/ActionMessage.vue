<script setup lang="ts">
export interface ActionState {
  success: boolean;
  error?: string;
}

const props = withDefaults(
  defineProps<{
    state: ActionState | null;
    successText?: string;
  }>(),
  { successText: "" },
);
</script>

<template>
  <template v-if="props.state">
    <p v-if="props.state.success && props.successText" class="action-success">
      {{ props.successText }}
    </p>
    <p v-else-if="!props.state.success" class="action-error" role="alert">
      {{ props.state.error }}
    </p>
  </template>
</template>

<style scoped>
.action-success {
  font-size: 0.8rem;
  color: var(--color-success);
  margin-top: 0.5rem;
}

.action-error {
  font-size: 0.8rem;
  color: var(--color-error);
  margin-top: 0.5rem;
}
</style>
