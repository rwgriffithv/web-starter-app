<script setup lang="ts">
import { RouterLink } from "vue-router";
</script>

<template>
  <main class="page">
    <div class="container not-found-view">
      <h1 class="not-found-code">404</h1>
      <p class="not-found-copy">Page not found.</p>
      <RouterLink to="/" class="btn btn-primary">Go Home</RouterLink>
    </div>
  </main>
</template>

<style scoped>
.not-found-view {
  text-align: center;
  padding: var(--space-6) 0;
}
.not-found-code {
  font-size: 3rem;
  font-weight: 800;
  margin-bottom: var(--space-2);
}
.not-found-copy {
  color: var(--color-muted);
  margin-bottom: var(--space-6);
}
</style>
