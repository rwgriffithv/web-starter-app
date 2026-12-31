<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import { fetchDashboard, type DashboardData } from "../api";

const data = ref<DashboardData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} B` : `${value.toFixed(1)} ${units[unit]}`;
}

async function load(): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  error.value = null;
  try {
    const result = await fetchDashboard(current.signal);
    if (disposed || id !== requestId) return;
    data.value = result;
  } catch {
    if (disposed || id !== requestId) return;
    data.value = null;
    error.value = "Dashboard data could not be loaded right now.";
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
  <PageHeader title="Dashboard" description="Overview of your application." />
  <p v-if="loading" class="admin-note">Loading dashboard…</p>
  <div v-else-if="error" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="onRetry">Retry</button>
  </div>
  <template v-else-if="data">
    <p class="scope-note">
      User and media totals are shared PostgreSQL/backend-service values across replicas.
    </p>
    <div class="stats">
      <div class="stat-card">
        <div class="value">{{ data.totalUsers }}</div>
        <div class="label">Total Users</div>
      </div>
      <div class="stat-card">
        <div class="value">{{ data.usableAdmins }}</div>
        <div class="label">Usable Admins</div>
      </div>
      <div class="stat-card">
        <div class="value">{{ data.recentUsers.length }}</div>
        <div class="label">Recent Users</div>
      </div>
    </div>

    <h2 class="section-heading">Media Service</h2>
    <div class="stats">
      <div class="stat-card" title="storage.media: assets kept live by a reference">
        <div class="value">{{ data.mediaStats ? data.mediaStats.referencedMedia : "—" }}</div>
        <div class="label">Referenced Media</div>
      </div>
      <div class="stat-card" title="storage.assets: all asset rows, referenced or not">
        <div class="value">{{ data.mediaStats ? data.mediaStats.totalAssets : "—" }}</div>
        <div class="label">Total Assets</div>
      </div>
      <div class="stat-card">
        <div class="value">
          {{ data.mediaStats ? formatBytes(data.mediaStats.storageBytes) : "—" }}
        </div>
        <div class="label">Storage Used</div>
      </div>
      <div class="stat-card">
        <div class="value">{{ data.mediaStats ? data.mediaStats.references : "—" }}</div>
        <div class="label">References</div>
      </div>
    </div>

    <h2 class="section-heading recent-heading">Recent Users</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Username</th>
            <th>Name</th>
            <th>Role</th>
            <th>Joined</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="user in data.recentUsers" :key="user.sub">
            <td data-label="Username">{{ user.username }}</td>
            <td data-label="Name">{{ user.name }}</td>
            <td data-label="Role">
              <span class="badge" :class="`badge-${user.role}`">{{ user.role }}</span>
            </td>
            <td data-label="Joined">{{ new Date(user.createdAt).toLocaleDateString() }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>

<style scoped>
.scope-note {
  margin: 0 0 var(--space-3);
  color: var(--color-muted);
  font-size: var(--text-sm);
}
.section-heading {
  margin: var(--space-5) 0 var(--space-3);
  font-size: var(--text-base);
  font-weight: 600;
}

.recent-heading {
  margin-top: 0;
}
</style>
