<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import GcForm from "../admin-components/GcForm.vue";
import LabelCatalogForm from "../admin-components/LabelCatalogForm.vue";
import MessageSettingsForm from "../admin-components/MessageSettingsForm.vue";
import {
  adminErrorMessage,
  fetchAdminMessagesPage,
  type AdminMessagesPageData,
} from "../admin-api";
import { formatUptime } from "../admin-types";

const data = shallowRef<AdminMessagesPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

const statCards = computed(() => {
  const stats = data.value?.stats;
  if (!stats) return [];
  return [
    { label: "Uptime", value: formatUptime(stats.uptimeSeconds) },
    { label: "Requests", value: stats.counters.requests },
    { label: "Rate limited", value: stats.counters.rateLimited },
    { label: "Messages", value: stats.storage.messages },
    { label: "Deliveries", value: stats.storage.deliveries },
    { label: "Unread", value: stats.storage.unread },
    { label: "Read", value: stats.storage.read },
    { label: "Archived", value: stats.storage.archived },
    { label: "Soft-deleted", value: stats.storage.softDeleted },
    { label: "Addresses", value: stats.storage.addresses },
    { label: "Preferences", value: stats.storage.preferences },
    { label: "Tombstones", value: stats.storage.tombstones },
    { label: "Email jobs pending", value: stats.emailJobs.pending },
    { label: "Email jobs sending", value: stats.emailJobs.sending },
    { label: "Email jobs sent", value: stats.emailJobs.sent },
    { label: "Email jobs failed", value: stats.emailJobs.failed },
    { label: "Email jobs skipped", value: stats.emailJobs.skipped },
  ];
});

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  if (showLoading) loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminMessagesPage(current.signal);
    if (current.signal.aborted) return;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted) return;
    error.value = adminErrorMessage(caught, "admin");
    if (showLoading) data.value = null;
  } finally {
    if (controller === current) {
      loading.value = false;
      controller = null;
    }
  }
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});
</script>

<template>
  <PageHeader
    title="Messages"
    description="Message service statistics, retention settings, labels, and cleanup."
  />
  <div class="message-admin">
    <p class="message-back">
      <RouterLink to="/admin/messages/groups">Group management and failed fan-out →</RouterLink>
    </p>
    <p class="message-back">
      <RouterLink to="/admin/messages/broadcast">All-active broadcast →</RouterLink>
    </p>
    <p class="message-back">
      <RouterLink to="/admin/messages/moderation">Content moderation and bans →</RouterLink>
    </p>

    <p v-if="loading" class="message-loading" role="status">Loading message settings…</p>
    <p v-else-if="error" class="message-error" role="alert">{{ error }}</p>
    <template v-else-if="data">
      <section class="message-section" aria-labelledby="message-stats-heading">
        <h2 id="message-stats-heading">Statistics</h2>
        <p v-if="data.stats === null" class="message-error">{{ data.statsError }}</p>
        <div v-else class="stats">
          <div v-for="card in statCards" :key="card.label" class="stat-card">
            <div class="value">{{ card.value }}</div>
            <div class="label">{{ card.label }}</div>
          </div>
        </div>
      </section>

      <section class="message-section" aria-labelledby="message-settings-heading">
        <h2 id="message-settings-heading">Settings</h2>
        <p v-if="data.settings === null" class="message-error">{{ data.settingsError }}</p>
        <MessageSettingsForm v-else :settings="data.settings" @saved="load(false)" />
      </section>

      <section class="message-section" aria-labelledby="message-labels-heading">
        <h2 id="message-labels-heading">Label catalog</h2>
        <div v-if="data.labelCatalog.warnings.length > 0" class="message-notice" role="status">
          <p>Label catalog warnings:</p>
          <ul>
            <li v-for="warning in data.labelCatalog.warnings" :key="warning">{{ warning }}</li>
          </ul>
        </div>
        <LabelCatalogForm
          :catalog="data.labelCatalog.catalog"
          :non-admin-cap="data.nonAdminCap"
          :max-groups="data.maxGroups"
          :max-threads="data.maxThreads"
          @saved="load(false)"
        />
      </section>

      <section class="message-section" aria-labelledby="message-maintenance-heading">
        <h2 id="message-maintenance-heading">Maintenance</h2>
        <GcForm @completed="load(false)" />
      </section>
    </template>
  </div>
</template>
