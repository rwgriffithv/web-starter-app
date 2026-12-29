<script setup lang="ts">
import { useSiteStore } from "@/features/site/store";
const site = useSiteStore();
const year = new Date().getFullYear();
</script>

<template>
  <footer>
    <div class="container">&copy; {{ year }} {{ site.config.siteName }}. All rights reserved.</div>
  </footer>
</template>
