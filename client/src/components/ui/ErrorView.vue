<script setup lang="ts">
const props = defineProps<{ error: Error | null }>();
const emit = defineEmits<{ retry: [] }>();
const isDev = import.meta.env.DEV;
</script>

<template>
  <main class="page">
    <div class="container error-view">
      <h1 class="error-title">Something went wrong</h1>
      <p class="error-copy">
        An unexpected error occurred. Please try again; if it continues, contact the site
        administrator.
      </p>
      <details v-if="isDev && props.error?.message" class="error-details">
        <summary>Error details (development only)</summary>
        <pre>{{ props.error.message }}</pre>
      </details>
      <button type="button" class="btn btn-primary" @click="emit('retry')">Try Again</button>
    </div>
  </main>
</template>

<style scoped>
.error-view {
  text-align: center;
  padding: var(--space-6) 0;
}
.error-title {
  font-size: 2rem;
  font-weight: 700;
  margin-bottom: var(--space-2);
}
.error-copy {
  color: var(--color-muted);
  margin-bottom: var(--space-6);
}
.error-details {
  text-align: left;
  margin-bottom: var(--space-4);
}
.error-details summary {
  cursor: pointer;
}
.error-details pre {
  white-space: pre-wrap;
  font-size: var(--text-xs);
}
</style>
