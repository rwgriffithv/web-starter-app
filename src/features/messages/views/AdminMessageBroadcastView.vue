<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import AbandonBroadcastForm from "../admin-components/AbandonBroadcastForm.vue";
import AdvanceBroadcastForm from "../admin-components/AdvanceBroadcastForm.vue";
import BroadcastAutoRunner from "../admin-components/BroadcastAutoRunner.vue";
import StartBroadcastForm from "../admin-components/StartBroadcastForm.vue";
import {
  adminErrorMessage,
  fetchAdminBroadcastPage,
  type AdminBroadcastPageData,
} from "../admin-api";
import {
  MESSAGE_BROADCAST_STATUS_LABELS,
  broadcastShortId,
  broadcastTerminalReason,
  formatUtcTimestamp,
  isBroadcastId,
  isTerminalBroadcastStatus,
  type BroadcastActionOutcome,
} from "../admin-types";

const BASE_PATH = "/admin/messages/broadcast";
const route = useRoute();
const router = useRouter();

function singleQuery(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

const rawBroadcastId = computed(() => singleQuery(route.query.broadcast));
const validBroadcastId = computed(() => {
  const raw = rawBroadcastId.value;
  return raw !== undefined && isBroadcastId(raw) ? raw : undefined;
});

const data = shallowRef<AdminBroadcastPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  if (showLoading) loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminBroadcastPage(validBroadcastId.value, current.signal);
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

watch(
  () => [rawBroadcastId.value, validBroadcastId.value] as const,
  () => {
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});

const records = computed(() => data.value?.records ?? []);

const current = computed(() => {
  const id = validBroadcastId.value;
  if (id === undefined) return null;
  const found = records.value.find((record) => record.broadcastId === id);
  if (found) return found;
  const fallback = data.value?.current;
  return fallback && fallback.broadcastId === id ? fallback : null;
});

const ownsCurrent = computed(() => current.value?.owned === true);
const currentTerminal = computed(() =>
  current.value ? isTerminalBroadcastStatus(current.value.status) : false,
);
const currentTerminalReason = computed(() =>
  current.value ? broadcastTerminalReason(current.value) : null,
);

const recordViews = computed(() =>
  records.value.map((record) => ({
    broadcastId: record.broadcastId,
    displayName: `Broadcast ${broadcastShortId(record.broadcastId)}`,
    subject: record.subject,
    statusLabel: MESSAGE_BROADCAST_STATUS_LABELS[record.status],
    startedByLabel: record.owned ? "Started by you" : "Started by another admin",
    entryCount: record.entryCount,
    eligibleCount: record.eligibleCount,
    updatedAtLabel: formatUtcTimestamp(record.updatedAt),
  })),
);

function onStarted(outcome: BroadcastActionOutcome): void {
  if (!outcome.success) return;
  const fallback = outcome.broadcastId
    ? `${BASE_PATH}?broadcast=${encodeURIComponent(outcome.broadcastId)}`
    : BASE_PATH;
  const target =
    outcome.redirectTo !== undefined && outcome.redirectTo.startsWith(BASE_PATH)
      ? outcome.redirectTo
      : fallback;
  if (route.fullPath === target) {
    void load(false);
    return;
  }
  void router.push(target);
}
</script>

<template>
  <PageHeader
    title="All-active broadcast"
    description="One-shot durable broadcast to all eligible users through an explicit audience."
  />
  <div class="message-admin">
    <p class="message-back">
      <RouterLink to="/admin/messages">← Back to message settings</RouterLink>
    </p>

    <p v-if="loading" class="message-loading" role="status">Loading broadcasts…</p>
    <p v-else-if="error" class="message-error" role="alert">{{ error }}</p>
    <template v-else-if="data">
      <p v-if="!data.configured" class="message-error">
        Messages are not configured for this deployment.
      </p>
      <p v-if="data.storageError" class="message-error" role="alert">
        {{ data.storageError }}
      </p>
      <p
        v-if="rawBroadcastId !== undefined && current === null && data.storageError === null"
        class="message-notice"
      >
        This broadcast record is not available. It may have expired or been cleared; start a new
        broadcast to send.
      </p>

      <section v-if="current" class="message-section" aria-labelledby="current-broadcast-heading">
        <h2 id="current-broadcast-heading">Broadcast: {{ current.broadcastId }}</h2>
        <dl class="message-meta-list">
          <dt>Status</dt>
          <dd>{{ MESSAGE_BROADCAST_STATUS_LABELS[current.status] }}</dd>
          <dt>Subject</dt>
          <dd>{{ current.subject }}</dd>
          <dt>Message</dt>
          <dd>{{ current.body }}</dd>
          <dt>Broadcast ID</dt>
          <dd>
            <code>{{ current.broadcastId }}</code>
          </dd>
          <template v-if="current.audienceId">
            <dt>Explicit audience</dt>
            <dd>Staged audience pending seal/send/cleanup</dd>
          </template>
          <dt>Audience entries</dt>
          <dd>{{ current.entryCount }}</dd>
          <dt>Eligible users scanned</dt>
          <dd>{{ current.eligibleCount }}</dd>
          <dt>Auth scan state</dt>
          <dd>
            {{ current.authCursor === undefined ? "Complete for current scan" : "In progress" }}
          </dd>
          <dt>Revision</dt>
          <dd>{{ current.revision }}</dd>
          <dt>Created</dt>
          <dd>{{ formatUtcTimestamp(current.createdAt) }}</dd>
          <dt>Updated</dt>
          <dd>{{ formatUtcTimestamp(current.updatedAt) }}</dd>
          <template v-if="current.messageId">
            <dt>Sent message</dt>
            <dd>
              <RouterLink :to="`/messages/outbox/${encodeURIComponent(current.messageId)}`">
                View outbox message and fan-out progress
              </RouterLink>
            </dd>
          </template>
          <template v-if="current.lastError">
            <dt>Last error</dt>
            <dd>{{ current.lastError }}</dd>
          </template>
        </dl>
        <p v-if="currentTerminal" class="message-notice">{{ currentTerminalReason }}</p>
        <p v-if="!ownsCurrent" class="message-notice">
          Only the admin who started this broadcast can continue or clean it up. You are viewing
          this record read-only.
        </p>
        <div v-if="!currentTerminal && ownsCurrent" class="message-actions">
          <BroadcastAutoRunner
            :broadcast-id="current.broadcastId"
            :status="current.status"
            :owns-current="ownsCurrent"
            @refresh="load(false)"
          />
          <AdvanceBroadcastForm :broadcast-id="current.broadcastId" @updated="load(false)" />
          <AbandonBroadcastForm :broadcast-id="current.broadcastId" @updated="load(false)" />
        </div>
      </section>

      <section class="message-section" aria-labelledby="start-broadcast-heading">
        <h2 id="start-broadcast-heading">Start a new broadcast</h2>
        <p class="message-help">
          Each broadcast gets a new payload-keyed id and one-shot explicit audience. Starting
          retries pending cleanup first; scanning adds eligible users in bounded idempotent batches;
          sealing freezes the target count; one plaintext message is sent only when recipients
          exist. Terminal broadcasts never resend.
        </p>
        <StartBroadcastForm @started="onStarted" />
      </section>

      <section class="message-section" aria-labelledby="broadcast-history-heading">
        <h2 id="broadcast-history-heading">Recent broadcasts</h2>
        <p v-if="recordViews.length === 0" class="message-empty">No broadcast records yet.</p>
        <ul v-else class="message-list">
          <li v-for="record in recordViews" :key="record.broadcastId" class="message-card">
            <RouterLink
              :to="`${BASE_PATH}?broadcast=${encodeURIComponent(record.broadcastId)}`"
              class="message-card-link"
            >
              <span class="message-meta">
                <span class="message-sender">{{ record.displayName }}</span>
                <span class="badge badge-guest">{{ record.statusLabel }}</span>
              </span>
              <span class="message-meta-line">
                {{ record.subject }} · {{ record.startedByLabel }} · Audience entries
                {{ record.entryCount }} · eligible {{ record.eligibleCount }} · updated
                {{ record.updatedAtLabel }}
              </span>
            </RouterLink>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
