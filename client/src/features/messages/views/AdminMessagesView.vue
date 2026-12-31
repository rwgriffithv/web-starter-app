<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import EmailJobsList from "../admin-components/EmailJobsList.vue";
import GcForm from "../admin-components/GcForm.vue";
import LabelCatalogForm from "../admin-components/LabelCatalogForm.vue";
import MessageSettingsForm from "../admin-components/MessageSettingsForm.vue";
import {
  adminErrorMessage,
  fetchAdminMessageGcStatus,
  fetchAdminMessagesPage,
  type AdminMessagesPageData,
} from "../admin-api";
import { formatUptime, formatUtcTimestamp, type GcResult, type GcRun } from "../admin-types";

const data = shallowRef<AdminMessagesPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

const gcStatus = shallowRef<GcRun | null>(null);
const gcStatusLoaded = ref(false);
const gcStatusLoading = ref(true);
const gcStatusError = ref<string | null>(null);
let gcController: AbortController | null = null;

const GC_SUMMARY_FIELDS: ReadonlyArray<{ key: keyof GcResult; label: string }> = [
  { key: "deliveriesPurged", label: "Deliveries purged" },
  { key: "messagesPurged", label: "Messages purged" },
  { key: "emailJobsPurged", label: "Email jobs purged" },
  { key: "audiencesPurged", label: "Audiences purged" },
  { key: "tombstonesCreated", label: "Tombstones created" },
  { key: "tombstonesPurged", label: "Tombstones purged" },
  { key: "verificationHashesCleared", label: "Verification hashes cleared" },
  { key: "moderationWarningsPurged", label: "Moderation warnings purged" },
  { key: "moderationEventsPurged", label: "Moderation events purged" },
];

const perReplicaCards = computed(() => {
  const stats = data.value?.stats;
  if (!stats) return [];
  return [
    { label: "Uptime", value: formatUptime(stats.uptimeSeconds) },
    { label: "Requests", value: stats.counters.requests },
    { label: "Rate limited", value: stats.counters.rateLimited },
    { label: "HTTP server errors", value: stats.counters.httpServerErrors },
    { label: "Emails sent", value: stats.counters.emailSent },
    { label: "Emails retried", value: stats.counters.emailRetried },
    { label: "Emails failed", value: stats.counters.emailFailed },
    { label: "Emails skipped", value: stats.counters.emailSkipped },
    { label: "Emails reclaimed", value: stats.counters.emailReclaimed },
    { label: "Fan-out batches", value: stats.counters.fanoutBatches },
    { label: "Fan-out completed", value: stats.counters.fanoutCompleted },
    { label: "Fan-out failed", value: stats.counters.fanoutFailed },
    { label: "GC started", value: stats.counters.gcStarted },
    { label: "GC completed", value: stats.counters.gcCompleted },
    { label: "GC failed", value: stats.counters.gcFailed },
    { label: "GC interrupted", value: stats.counters.gcInterrupted },
  ];
});

const sharedCards = computed(() => {
  const stats = data.value?.stats;
  if (!stats) return [];
  return [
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

async function loadGcStatus(showLoading = true): Promise<void> {
  gcController?.abort();
  const current = new AbortController();
  gcController = current;
  if (showLoading) gcStatusLoading.value = true;
  gcStatusError.value = null;
  try {
    const result = await fetchAdminMessageGcStatus(current.signal);
    if (current.signal.aborted) return;
    gcStatus.value = result;
    gcStatusLoaded.value = true;
  } catch (caught) {
    if (current.signal.aborted) return;
    gcStatusError.value = adminErrorMessage(caught, "gc");
  } finally {
    if (gcController === current) {
      if (showLoading) gcStatusLoading.value = false;
      gcController = null;
    }
  }
}

function onGcCompleted(): void {
  void load(false);
  void loadGcStatus(false);
}

function onEmailRetried(): void {
  void load(false);
}

onMounted(() => {
  void load();
  void loadGcStatus();
});

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
  gcController?.abort();
  gcController = null;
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
        <template v-else>
          <h3>Per-serving-replica counters</h3>
          <p class="stats-scope-note">
            Uptime and in-memory counters describe only the replica that served this request.
          </p>
          <div class="stats">
            <div v-for="card in perReplicaCards" :key="card.label" class="stat-card">
              <div class="value">{{ card.value }}</div>
              <div class="label">{{ card.label }}</div>
            </div>
          </div>
          <h3>Shared database totals</h3>
          <p class="stats-scope-note">
            Storage and email-job counts are read from PostgreSQL and are shared across replicas.
          </p>
          <div class="stats">
            <div v-for="card in sharedCards" :key="card.label" class="stat-card">
              <div class="value">{{ card.value }}</div>
              <div class="label">{{ card.label }}</div>
            </div>
          </div>
        </template>
      </section>

      <section class="message-section" aria-labelledby="message-email-jobs-heading">
        <h2 id="message-email-jobs-heading">Failed email jobs</h2>
        <EmailJobsList @retried="onEmailRetried" />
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

      <section class="message-section" aria-labelledby="message-gc-status-heading">
        <h2 id="message-gc-status-heading">Cleanup status</h2>
        <p v-if="gcStatusLoading && !gcStatusLoaded" class="message-loading" role="status">
          Loading cleanup status...
        </p>
        <template v-else>
          <p v-if="gcStatusError" class="message-error" role="alert">{{ gcStatusError }}</p>
          <dl v-if="gcStatus" class="message-meta-list" aria-label="Cleanup status summary">
            <div>
              <dt>Run ID</dt>
              <dd>{{ gcStatus.runId }}</dd>
            </div>
            <div>
              <dt>Trigger</dt>
              <dd>{{ gcStatus.trigger }}</dd>
            </div>
            <div>
              <dt>State</dt>
              <dd>{{ gcStatus.state }}</dd>
            </div>
            <div>
              <dt>Started</dt>
              <dd>{{ formatUtcTimestamp(gcStatus.startedAt) }}</dd>
            </div>
            <div>
              <dt>Updated</dt>
              <dd>{{ formatUtcTimestamp(gcStatus.updatedAt) }}</dd>
            </div>
            <div>
              <dt>Finished</dt>
              <dd>
                {{
                  gcStatus.finishedAt === null
                    ? "Not finished"
                    : formatUtcTimestamp(gcStatus.finishedAt)
                }}
              </dd>
            </div>
            <div>
              <dt>Error code</dt>
              <dd>{{ gcStatus.errorCode ?? "None" }}</dd>
            </div>
            <div v-for="field in GC_SUMMARY_FIELDS" :key="field.key">
              <dt>{{ field.label }}</dt>
              <dd>{{ gcStatus.result[field.key] }}</dd>
            </div>
          </dl>
          <p v-else-if="!gcStatusError" class="message-empty">
            No cleanup runs have been recorded yet.
          </p>
        </template>
      </section>

      <section class="message-section" aria-labelledby="message-maintenance-heading">
        <h2 id="message-maintenance-heading">Maintenance</h2>
        <GcForm @completed="onGcCompleted" />
      </section>
    </template>
  </div>
</template>

<style scoped>
.stats-scope-note {
  margin: 0.25rem 0 0.75rem;
  color: var(--color-muted);
  font-size: var(--text-sm);
}
</style>
