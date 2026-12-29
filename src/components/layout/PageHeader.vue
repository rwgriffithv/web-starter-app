<script setup lang="ts">
defineProps<{ title: string; description?: string }>();
</script>

<template>
  <header class="page-header">
    <h1>{{ title }}</h1>
    <p v-if="description">{{ description }}</p>
  </header>
</template>

<style scoped>
.page-header {
  margin-bottom: var(--space-5);
}

.page-header h1 {
  margin-bottom: var(--space-1);
  font-size: var(--text-xl);
  font-weight: 700;
  line-height: 1.25;
}

.page-header p {
  max-width: 68ch;
  color: var(--color-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
}
</style>
