<script setup lang="ts">
const props = defineProps<{ error: Error | null }>();
const emit = defineEmits<{ retry: [] }>();
const isDev = import.meta.env.DEV;
</script>

<template>
  <main class="page">
    <div class="container" style="text-align: center; padding: 4rem 0">
      <h1 style="font-size: 2rem; font-weight: 700; margin-bottom: 0.5rem">Something went wrong</h1>
      <p style="color: var(--color-muted); margin-bottom: 2rem">
        An unexpected error occurred. Please try again; if it continues, contact the site
        administrator.
      </p>
      <details v-if="isDev && props.error?.message" style="text-align: left; margin-bottom: 1rem">
        <summary style="cursor: pointer">Error details (development only)</summary>
        <pre style="white-space: pre-wrap; font-size: 0.8rem">{{ props.error.message }}</pre>
      </details>
      <button type="button" class="btn btn-primary" @click="emit('retry')">Try Again</button>
    </div>
  </main>
</template>
