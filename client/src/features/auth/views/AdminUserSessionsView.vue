<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import NotFoundView from "@/components/ui/NotFoundView.vue";
import PaginationNav from "@/components/ui/PaginationNav.vue";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import RevokeButton from "../components/RevokeButton.vue";
import {
  describeAuthError,
  fetchUserSessions,
  isNotFoundError,
  revokeAllUserSessions,
  revokeUserSession,
} from "../api";
import type { SessionSummary } from "../types";

const route = useRoute();
const sub = computed(() => {
  const raw = route.params.sub;
  return Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
});
const requestedPage = computed(() => parsePageParam(route.query.page ?? undefined));
const username = ref("");
const sessions = ref<SessionSummary[] | null>(null);
const total = ref(0);
const page = ref(1);
const limit = ref(20);
const loading = ref(true);
const notFound = ref(false);
const unavailable = ref(false);
const unavailableMessage = ref("The auth service is unavailable. Try again shortly.");
const listError = ref(false);
const revokeAllState = ref<ActionState | null>(null);
const revokeAllPending = ref(false);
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
  notFound.value = false;
  unavailable.value = false;
  listError.value = false;
  try {
    const result = await fetchUserSessions(sub.value, requestedPage.value, current.signal);
    if (disposed || id !== requestId) return;
    username.value = result.username;
    total.value = result.total;
    limit.value = result.pageSize || 20;
    page.value = clampPage(result.page, result.total, limit.value);
    sessions.value = result.items;
  } catch (caught) {
    if (disposed || id !== requestId) return;
    if (isNotFoundError(caught)) {
      notFound.value = true;
    } else {
      unavailable.value = true;
      unavailableMessage.value = describeAuthError(
        caught,
        "The auth service is unavailable. Try again shortly.",
      );
    }
    sessions.value = null;
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

watch(
  [sub, requestedPage],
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
const encodedSub = computed(() => encodeURIComponent(sub.value));

async function onRevoke(sessionId: string): Promise<void> {
  try {
    await revokeUserSession(sub.value, sessionId);
    await load();
  } catch (caught) {
    throw new Error(describeAuthError(caught, "Failed to revoke the session."));
  }
}

async function revokeAll(): Promise<void> {
  if (revokeAllPending.value) return;
  if (!window.confirm(`Sign "${username.value}" out of every session?`)) return;
  revokeAllPending.value = true;
  revokeAllState.value = null;
  try {
    await revokeAllUserSessions(sub.value);
    revokeAllState.value = { success: true };
    await load();
  } catch (caught) {
    revokeAllState.value = {
      success: false,
      error: describeAuthError(caught, "Failed to revoke the user's sessions."),
    };
  } finally {
    revokeAllPending.value = false;
  }
}

function onRevokeAll(): void {
  void revokeAll();
}

function onRetry(): void {
  void load();
}
</script>

<template>
  <NotFoundView v-if="notFound" />
  <template v-else-if="unavailable">
    <PageHeader title="User Sessions" description="Sessions for this account." />
    <p class="admin-note">{{ unavailableMessage }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </template>
  <template v-else>
    <PageHeader
      :title="`Sessions: ${username || sub}`"
      description="Active sign-ins for this account. Revoking a session signs that device out."
    />
    <p class="back-link"><RouterLink to="/admin/users">← Back to users</RouterLink></p>
    <form class="revoke-all-form" @submit.prevent="onRevokeAll">
      <button type="submit" class="btn btn-outline" :disabled="revokeAllPending">
        {{ revokeAllPending ? "Revoking…" : "Sign out everywhere" }}
      </button>
      <ActionMessage
        :state="revokeAllState"
        :pending="revokeAllPending"
        pending-text="Revoking all sessions..."
        success-text="All sessions revoked."
      />
    </form>

    <p v-if="loading" class="admin-note">Loading sessions…</p>
    <p v-else-if="listError" class="admin-note">Sessions could not be listed right now.</p>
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
            <th>IP / agent</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="session in sessions" :key="session.id">
            <td data-label="Session">
              <code :title="session.id">{{ session.id.slice(0, 12) }}…</code>
            </td>
            <td data-label="Client">{{ session.clientId }}</td>
            <td data-label="Created">{{ new Date(session.createdAt).toLocaleString() }}</td>
            <td data-label="Last seen">{{ new Date(session.lastSeenAt).toLocaleString() }}</td>
            <td data-label="Expires">
              <div>idle {{ formatInstant(session.idleExpiresAt) }}</div>
              <div>absolute {{ formatInstant(session.absoluteExpiresAt) }}</div>
            </td>
            <td data-label="IP / agent">
              <div>{{ session.clientIp ?? "—" }}</div>
              <div class="user-agent">{{ session.userAgent ?? "" }}</div>
            </td>
            <td data-label="Action">
              <RevokeButton :action="() => onRevoke(session.id)" @done="onRetry" />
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
      :base-path="`/admin/users/${encodedSub}/sessions`"
      item-label="sessions"
    />
  </template>
</template>

<style scoped>
.back-link {
  margin-bottom: var(--space-4);
  font-size: var(--text-sm);
}

.revoke-all-form {
  margin-bottom: var(--space-4);
}

.user-agent {
  font-size: var(--text-xs);
  color: var(--color-muted);
  overflow-wrap: anywhere;
}
</style>
