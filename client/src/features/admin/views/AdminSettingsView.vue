<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import SiteNameForm from "../components/SiteNameForm.vue";
import { fetchAdminSettings, type AdminSettingsData } from "../api";

const data = ref<AdminSettingsData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

async function load(): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminSettings(current.signal);
    if (disposed || id !== requestId) return;
    data.value = result;
  } catch {
    if (disposed || id !== requestId) return;
    data.value = null;
    error.value = "Settings could not be loaded right now.";
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

function onRetry(): void {
  void load();
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});
</script>

<template>
  <PageHeader title="General Settings" description="Application name and runtime information." />
  <p v-if="loading" class="admin-note" role="status">Loading settings…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note" role="alert">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </div>
  <div v-else-if="data" class="settings-body">
    <SiteNameForm :site-name="data.siteName" />

    <div class="runtime-info">
      <div class="info-block">
        <h2>Database</h2>
        <p>PostgreSQL with separate logical databases per service; shared across all replicas.</p>
      </div>
      <div class="info-block">
        <h2>Build</h2>
        <p>Vue 3 &middot; TypeScript (strict) &middot; Vite</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-body {
  max-width: 40rem;
}

.runtime-info {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
  gap: var(--space-4);
  margin-top: var(--space-6);
  padding-top: var(--space-5);
  border-top: 1px solid var(--color-border);
}

.info-block h2 {
  font-size: var(--text-sm);
  font-weight: 600;
  margin-bottom: var(--space-1);
}

.info-block p {
  font-size: var(--text-sm);
  color: var(--color-muted);
}
</style>
