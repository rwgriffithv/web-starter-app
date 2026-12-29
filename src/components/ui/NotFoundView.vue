<script setup lang="ts">
import { RouterLink } from "vue-router";
</script>

<template>
  <main class="page">
    <div class="container" style="text-align: center; padding: 4rem 0">
      <h1 style="font-size: 3rem; font-weight: 800; margin-bottom: 0.5rem">404</h1>
      <p style="color: var(--color-muted); margin-bottom: 2rem">Page not found.</p>
      <RouterLink to="/" class="btn btn-primary">Go Home</RouterLink>
    </div>
  </main>
</template>
