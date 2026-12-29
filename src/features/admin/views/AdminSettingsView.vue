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

async function load(): Promise<void> {
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminSettings(controller.signal);
    if (disposed) return;
    data.value = result;
  } catch {
    if (disposed) return;
    data.value = null;
    error.value = "Settings could not be loaded right now.";
  } finally {
    if (!disposed) loading.value = false;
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
  <p v-if="loading" class="admin-note">Loading settings…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </div>
  <div v-else-if="data" class="settings-body">
    <SiteNameForm :site-name="data.siteName" />

    <div class="runtime-info">
      <div class="info-block">
        <h3>Database</h3>
        <p>
          SQLite (WAL mode) &mdash;
          {{ data.databasePath || "data/app/sqlite/dev.db" }}
        </p>
      </div>
      <div class="info-block">
        <h3>Build</h3>
        <p>Vue 3 &middot; TypeScript (strict) &middot; Vite 8</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-body {
  max-width: 500px;
}

.admin-note {
  font-size: 0.85rem;
  color: var(--color-muted);
  margin-bottom: 1rem;
}

.admin-unavailable {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
}

.runtime-info {
  margin-top: 2rem;
  border-top: 1px solid var(--color-border);
  padding-top: 1.5rem;
}

.info-block {
  margin-bottom: 1.5rem;
}

.info-block h3 {
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 0.25rem;
}

.info-block p {
  font-size: 0.8rem;
  color: var(--color-muted);
}
</style>
