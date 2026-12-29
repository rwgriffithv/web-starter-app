<script setup lang="ts">
import { RouterLink } from "vue-router";

const props = defineProps<{
  page: number;
  totalPages: number;
  from: number;
  to: number;
  total: number;
  basePath: string;
  itemLabel: string;
  /** Preserves extra query parameters (such as a search query). */
  query?: Record<string, string>;
}>();

function target(targetPage: number): { path: string; query: Record<string, string> } {
  const query: Record<string, string> = { ...props.query };
  if (targetPage === 1) {
    delete query.page;
  } else {
    query.page = String(targetPage);
  }
  return { path: props.basePath, query };
}
</script>

<template>
  <nav class="pagination-nav" aria-label="Pagination">
    <RouterLink v-if="props.page > 1" :to="target(props.page - 1)" class="btn btn-outline">
      Previous
    </RouterLink>
    <span v-else class="btn btn-outline" aria-disabled="true">Previous</span>
    <span class="pagination-range">
      Page {{ props.page }} of {{ props.totalPages }} · Showing {{ props.from }}–{{ props.to }} of
      {{ props.total }} {{ props.itemLabel }}
    </span>
    <RouterLink
      v-if="props.page < props.totalPages"
      :to="target(props.page + 1)"
      class="btn btn-outline"
    >
      Next
    </RouterLink>
    <span v-else class="btn btn-outline" aria-disabled="true">Next</span>
  </nav>
</template>

<style scoped>
.pagination-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 1rem;
  margin-top: 1rem;
}

.pagination-range {
  font-size: 0.85rem;
  color: var(--color-muted);
}
</style>
