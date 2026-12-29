<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import PaginationNav from "@/components/ui/PaginationNav.vue";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "@/lib/pagination";
import CreateUserForm from "../components/CreateUserForm.vue";
import UserRowActions from "../components/UserRowActions.vue";
import { fetchAdminUsers } from "../api";
import { useAuthStore } from "../store";
import type { AdminUsersPageData } from "../types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const requestedPage = computed(() => parsePageParam(route.query.page ?? undefined));
const searchQuery = computed(() => {
  const raw = route.query.q;
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0] : "";
  return typeof raw === "string" ? raw : "";
});
const searchInput = ref(searchQuery.value);

const data = ref<AdminUsersPageData | null>(null);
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
    const result = await fetchAdminUsers(
      { page: requestedPage.value, q: searchQuery.value },
      controller.signal,
    );
    if (disposed) return;
    data.value = result;
  } catch {
    if (disposed) return;
    data.value = null;
    error.value = "Users could not be loaded right now.";
  } finally {
    if (!disposed) loading.value = false;
  }
}

watch(
  [requestedPage, searchQuery],
  () => {
    searchInput.value = searchQuery.value;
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
const paginationQuery = computed<Record<string, string>>(() =>
  searchQuery.value ? { q: searchQuery.value } : {},
);

function submitSearch(): void {
  const query = searchInput.value.trim();
  const next: Record<string, string> = {};
  if (query) next.q = query;
  void router.replace({ path: "/admin/users", query: next });
}

function clearSearch(): void {
  searchInput.value = "";
  void router.replace({ path: "/admin/users", query: {} });
}

function onCreated(): void {
  if (requestedPage.value !== 1) {
    void router.replace({ path: "/admin/users", query: paginationQuery.value });
    return;
  }
  void load();
}

function onChanged(): void {
  void load();
}

function onRetry(): void {
  void load();
}
</script>

<template>
  <PageHeader title="Users" description="Create and remove user accounts." />
  <p class="users-links">
    <RouterLink to="/admin/users/deleted">Deleted accounts →</RouterLink>
    <RouterLink to="/admin/messages/moderation">Message moderation directory →</RouterLink>
  </p>

  <form class="user-search" role="search" @submit.prevent="submitSearch">
    <label for="users-search">Search users</label>
    <div class="user-search-row">
      <input
        id="users-search"
        v-model="searchInput"
        type="search"
        name="q"
        placeholder="Search by username or name"
        maxlength="128"
      />
      <button type="submit" class="btn btn-outline">Search</button>
      <button v-if="searchQuery" type="button" class="btn btn-outline" @click="clearSearch">
        Clear
      </button>
    </div>
  </form>

  <CreateUserForm :password-min-length="data?.passwordMinLength ?? null" @created="onCreated" />

  <p v-if="data?.moderationError" class="message-error" role="alert">
    {{ data.moderationError }}
  </p>

  <p v-if="loading" class="admin-note">Loading users…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </div>
  <template v-else-if="data">
    <p v-if="data.items.length === 0" class="admin-note">No users found.</p>
    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Username</th>
            <th>Name</th>
            <th>Role</th>
            <th>Joined</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in data.items" :key="user.sub">
            <td data-label="Username">
              {{ user.username }}
              <span v-if="user.verifiedAt" class="badge badge-verified">verified</span>
            </td>
            <td data-label="Name">
              {{ user.name }}
              <div
                v-if="
                  user.moderation?.activeBan || (user.moderation?.unacknowledgedWarnings ?? 0) > 0
                "
                class="moderation-badges"
              >
                <span v-if="user.moderation?.activeBan" class="badge badge-warning">
                  Messaging restricted
                </span>
                <span
                  v-if="(user.moderation?.unacknowledgedWarnings ?? 0) > 0"
                  class="badge badge-guest"
                >
                  {{ user.moderation?.unacknowledgedWarnings }} unacknowledged warning{{
                    (user.moderation?.unacknowledgedWarnings ?? 0) === 1 ? "" : "s"
                  }}
                </span>
              </div>
            </td>
            <td data-label="Role">
              <span class="badge" :class="`badge-${user.role}`">{{ user.role }}</span>
            </td>
            <td data-label="Joined">{{ new Date(user.createdAt).toLocaleDateString() }}</td>
            <td data-label="Actions">
              <div class="actions-column">
                <RouterLink
                  class="btn btn-outline"
                  :to="`/admin/users/${encodeURIComponent(user.sub)}/sessions`"
                >
                  Sessions
                </RouterLink>
                <UserRowActions
                  :user="user"
                  :is-self="user.sub === auth.user?.sub"
                  :message-configured="data.messageConfigured"
                  @changed="onChanged"
                />
              </div>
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
      base-path="/admin/users"
      item-label="users"
      :query="paginationQuery"
    />
  </template>
</template>

<style scoped>
.users-links {
  margin-bottom: 1rem;
  font-size: 0.85rem;
  display: flex;
  gap: 1rem;
  flex-wrap: wrap;
}

.user-search {
  margin-bottom: 1.5rem;
  max-width: 34rem;
}

.user-search label {
  display: block;
  font-size: 0.8rem;
  font-weight: 500;
  margin-bottom: 0.25rem;
}

.user-search-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.user-search input {
  flex: 1 1 12rem;
  min-width: 0;
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.85rem;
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

.moderation-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin-top: 0.25rem;
}

.badge-verified {
  margin-left: 0.4rem;
}

.badge-warning {
  background: #fef3c7;
  color: #92400e;
}

.actions-column {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: flex-start;
}
</style>
