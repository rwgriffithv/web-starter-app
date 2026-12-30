<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import PaginationNav from "@/components/ui/PaginationNav.vue";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import RevokeButton from "../components/RevokeButton.vue";
import SessionProbe from "../components/SessionProbe.vue";
import { describeAuthError, fetchAdminSessions, revokeOtherSessions, revokeSession } from "../api";
import type { SessionSummary } from "../types";

const route = useRoute();
const requestedPage = computed(() => parsePageParam(route.query.page ?? undefined));
const sessions = ref<SessionSummary[] | null>(null);
const total = ref(0);
const page = ref(1);
const limit = ref(20);
const loading = ref(true);
const error = ref<string | null>(null);
const revokeOthersState = ref<ActionState | null>(null);
const revokeOthersPending = ref(false);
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
    const result = await fetchAdminSessions(requestedPage.value, current.signal);
    if (disposed || id !== requestId) return;
    total.value = result.total;
    limit.value = result.limit || 20;
    page.value = clampPage(result.page, result.total, limit.value);
    sessions.value = result.items;
  } catch (caught) {
    if (disposed || id !== requestId) return;
    sessions.value = null;
    error.value = describeAuthError(
      caught,
      "Auth service unavailable, or this session could not be listed.",
    );
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

watch(
  requestedPage,
  () => {
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});

function formatInstant(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString();
}

const totalPages = computed(() => pageCount(total.value, limit.value));
const from = computed(() => (total.value === 0 ? 0 : offsetForPage(page.value, limit.value) + 1));
const to = computed(() => offsetForPage(page.value, limit.value) + (sessions.value?.length ?? 0));

async function onRevoke(sessionId: string): Promise<void> {
  try {
    await revokeSession(sessionId);
    await load();
  } catch (caught) {
    throw new Error(describeAuthError(caught, "Failed to revoke the session."));
  }
}

async function revokeOthers(): Promise<void> {
  if (revokeOthersPending.value) return;
  revokeOthersPending.value = true;
  revokeOthersState.value = null;
  try {
    await revokeOtherSessions();
    revokeOthersState.value = { success: true };
    await load();
  } catch (caught) {
    revokeOthersState.value = {
      success: false,
      error: describeAuthError(caught, "Failed to revoke the other sessions."),
    };
  } finally {
    revokeOthersPending.value = false;
  }
}

function onRevokeOthers(): void {
  void revokeOthers();
}

function onReload(): void {
  void load();
}
</script>

<template>
  <PageHeader
    title="Sessions"
    description="Active sign-ins for your account. Tokens stay server-side."
  />
  <p class="admin-note">
    Revoking a session signs that device out. Revoking your current session will return you to the
    login page on the next request.
  </p>
  <SessionProbe />
  <form class="revoke-others-form" @submit.prevent="onRevokeOthers">
    <button type="submit" class="btn btn-outline" :disabled="revokeOthersPending">
      {{ revokeOthersPending ? "Revoking…" : "Sign out other sessions" }}
    </button>
    <ActionMessage
      :state="revokeOthersState"
      :pending="revokeOthersPending"
      pending-text="Revoking other sessions..."
      success-text="Other sessions revoked."
    />
  </form>

  <p v-if="loading" class="admin-note">Loading sessions…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onReload">Retry</button>
  </div>
  <p v-else-if="!sessions || sessions.length === 0" class="admin-note">No active sessions.</p>
  <div v-else class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Session</th>
          <th>Client</th>
          <th>Created</th>
          <th>Last seen</th>
          <th>Expires</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="session in sessions" :key="session.id">
          <td data-label="Session">
            <code :title="session.id">{{ session.id.slice(0, 12) }}…</code>
            <span v-if="session.current" class="badge current-badge">current</span>
          </td>
          <td data-label="Client">{{ session.clientId }}</td>
          <td data-label="Created">{{ new Date(session.createdAt).toLocaleString() }}</td>
          <td data-label="Last seen">{{ new Date(session.lastSeenAt).toLocaleString() }}</td>
          <td data-label="Expires">
            <div>idle {{ formatInstant(session.idleExpiresAt) }}</div>
            <div>absolute {{ formatInstant(session.absoluteExpiresAt) }}</div>
          </td>
          <td data-label="Action">
            <RevokeButton :action="() => onRevoke(session.id)" @done="onReload" />
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <PaginationNav
    v-if="sessions !== null && sessions.length > 0"
    :page="page"
    :total-pages="totalPages"
    :from="from"
    :to="to"
    :total="total"
    base-path="/admin/sessions"
    item-label="sessions"
  />
</template>

<style scoped>
.revoke-others-form {
  margin-bottom: var(--space-4);
}

.current-badge {
  margin-left: var(--space-2);
}

.user-agent {
  font-size: var(--text-xs);
  color: var(--color-muted);
  overflow-wrap: anywhere;
}
</style>
