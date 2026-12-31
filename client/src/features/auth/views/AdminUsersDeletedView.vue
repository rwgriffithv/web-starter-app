<script setup lang="ts">
import { formatLocalDateTime } from "@/lib/format";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import PaginationNav from "@/components/ui/PaginationNav.vue";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import { describeAuthError, fetchDeletedUsers, mapUserActionError, purgeUser } from "../api";
import type { DeletedUsersPageData, DeletedUserRow } from "../types";

const route = useRoute();
const requestedPage = computed(() => parsePageParam(route.query.page ?? undefined));
const data = ref<DeletedUsersPageData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const purgeStates = ref<Record<string, ActionState | null>>({});
const purgePending = ref<Record<string, boolean>>({});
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
    const result = await fetchDeletedUsers(requestedPage.value, current.signal);
    if (disposed || id !== requestId) return;
    data.value = result;
  } catch (caught) {
    if (disposed || id !== requestId) return;
    data.value = null;
    error.value = describeAuthError(caught, "Deleted accounts could not be loaded right now.");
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

const page = computed(() => {
  const current = data.value;
  if (!current) return requestedPage.value;
  return clampPage(current.page, current.total, current.pageSize);
});
const totalPages = computed(() => pageCount(data.value?.total ?? 0, data.value?.pageSize ?? 20));
const from = computed(() =>
  (data.value?.total ?? 0) === 0 ? 0 : offsetForPage(page.value, data.value?.pageSize ?? 20) + 1,
);
const to = computed(
  () => offsetForPage(page.value, data.value?.pageSize ?? 20) + (data.value?.items.length ?? 0),
);

async function purge(user: DeletedUserRow): Promise<void> {
  if (purgePending.value[user.sub]) return;
  if (
    !window.confirm(
      `Permanently delete "${user.username}"? This cannot be undone and frees the username for reuse.`,
    )
  ) {
    return;
  }
  purgePending.value = { ...purgePending.value, [user.sub]: true };
  purgeStates.value = { ...purgeStates.value, [user.sub]: null };
  try {
    await purgeUser(user.sub);
    purgeStates.value = { ...purgeStates.value, [user.sub]: { success: true } };
    await load();
  } catch (caught) {
    purgeStates.value = {
      ...purgeStates.value,
      [user.sub]: {
        success: false,
        error: mapUserActionError(caught, "Failed to delete the user permanently."),
      },
    };
  } finally {
    purgePending.value = { ...purgePending.value, [user.sub]: false };
  }
}

function onPurge(user: DeletedUserRow): void {
  void purge(user);
}

function onRetry(): void {
  void load();
}
</script>

<template>
  <PageHeader
    title="Deleted accounts"
    description="Removed accounts keep their username reserved until they are deleted permanently."
  />
  <p class="back-link"><RouterLink to="/admin/users">← Back to users</RouterLink></p>

  <p v-if="loading" class="admin-note" role="status">Loading deleted accounts…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note" role="alert">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </div>
  <template v-else-if="data">
    <p v-if="data.items.length === 0" class="admin-note">
      No deleted accounts. Removing a user from the users page moves it here.
    </p>
    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Username</th>
            <th>Name</th>
            <th>Deleted</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in data.items" :key="user.sub">
            <td data-label="Username">
              {{ user.username }}
              <span class="badge badge-deleted">deleted</span>
            </td>
            <td data-label="Name">{{ user.name }}</td>
            <td data-label="Deleted">
              {{ user.deletedAt ? formatLocalDateTime(user.deletedAt) : "—" }}
            </td>
            <td data-label="Actions">
              <form @submit.prevent="onPurge(user)">
                <button
                  type="submit"
                  class="btn btn-outline"
                  :disabled="purgePending[user.sub]"
                  :title="`Delete ${user.username} permanently`"
                >
                  {{ purgePending[user.sub] ? "Deleting..." : "Delete permanently" }}
                </button>
                <ActionMessage
                  :state="purgeStates[user.sub] ?? null"
                  :pending="purgePending[user.sub] ?? false"
                  pending-text="Deleting user permanently..."
                  success-text="Deleted permanently."
                />
              </form>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <PaginationNav
      v-if="data.total > 0"
      :page="page"
      :total-pages="totalPages"
      :from="from"
      :to="to"
      :total="data.total"
      base-path="/admin/users/deleted"
      item-label="deleted accounts"
    />
  </template>
</template>

<style scoped>
.back-link {
  margin-bottom: var(--space-4);
  font-size: var(--text-sm);
}

.badge-deleted {
  margin-left: var(--space-2);
  background: var(--color-surface);
  color: var(--color-muted);
}
</style>
