<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { adminErrorMessage, fetchAdminEmailJobs, retryAdminEmailJob } from "../admin-api";
import { formatUtcTimestamp, type AdminEmailJob, type AdminEmailJobsList } from "../admin-types";
import { isAbortError } from "../errors";

const props = withDefaults(defineProps<{ pageSize?: number }>(), {
  pageSize: 10,
});

const emit = defineEmits<{ retried: [] }>();

const jobs = ref<AdminEmailJob[]>([]);
const nextCursor = ref<string | null>(null);
const currentCursor = ref<string | undefined>(undefined);
const previousCursors = ref<Array<string | undefined>>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const retryingIds = ref<Set<string>>(new Set());
const retryErrors = ref<Record<string, string>>({});

let controller: AbortController | null = null;
let requestGeneration = 0;

const hasPrevious = computed(() => previousCursors.value.length > 0);
const hasNext = computed(() => nextCursor.value !== null);
const limit = computed(() => {
  const raw = props.pageSize;
  return Number.isSafeInteger(raw) && raw >= 1 && raw <= 100 ? raw : 10;
});

function isRetrying(jobId: string): boolean {
  return retryingIds.value.has(jobId);
}

async function load(cursor: string | undefined, showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  const token = ++requestGeneration;
  if (showLoading) loading.value = true;
  error.value = null;
  try {
    const result: AdminEmailJobsList = await fetchAdminEmailJobs(
      {
        state: "failed",
        limit: limit.value,
        ...(cursor === undefined ? {} : { cursor }),
      },
      current.signal,
    );
    if (current.signal.aborted || token !== requestGeneration) return;
    jobs.value = result.jobs;
    nextCursor.value = result.nextCursor;
  } catch (caught) {
    if (current.signal.aborted || token !== requestGeneration || isAbortError(caught)) return;
    error.value = adminErrorMessage(caught, "admin");
    jobs.value = [];
    nextCursor.value = null;
  } finally {
    if (controller === current && token === requestGeneration) {
      loading.value = false;
      controller = null;
    }
  }
}

function retryLoad(): void {
  void load(currentCursor.value);
}

function goNext(): void {
  const cursor = nextCursor.value;
  if (cursor === null) return;
  previousCursors.value = [...previousCursors.value, currentCursor.value];
  currentCursor.value = cursor;
  void load(cursor);
}

function goPrevious(): void {
  if (previousCursors.value.length === 0) return;
  const stack = [...previousCursors.value];
  const previous = stack.pop();
  previousCursors.value = stack;
  currentCursor.value = previous;
  void load(previous);
}

async function retryJob(job: AdminEmailJob): Promise<void> {
  if (isRetrying(job.id)) return;
  const pending = new Set(retryingIds.value);
  pending.add(job.id);
  retryingIds.value = pending;
  const nextErrors = { ...retryErrors.value };
  delete nextErrors[job.id];
  retryErrors.value = nextErrors;
  try {
    const result = await retryAdminEmailJob(job.id);
    if (!result.success) {
      retryErrors.value = { ...retryErrors.value, [job.id]: result.error };
      return;
    }
    emit("retried");
    await load(currentCursor.value, false);
  } catch (caught) {
    if (isAbortError(caught)) return;
    retryErrors.value = { ...retryErrors.value, [job.id]: adminErrorMessage(caught, "admin") };
  } finally {
    const remaining = new Set(retryingIds.value);
    remaining.delete(job.id);
    retryingIds.value = remaining;
  }
}

onMounted(() => {
  void load(undefined);
});

onBeforeUnmount(() => {
  requestGeneration += 1;
  controller?.abort();
  controller = null;
});
</script>

<template>
  <div>
    <p v-if="loading" class="message-loading" role="status">Loading failed email jobs...</p>
    <div v-else-if="error" class="message-error" role="alert">
      <p>{{ error }}</p>
      <button type="button" class="btn btn-outline" @click="retryLoad">Retry loading</button>
    </div>
    <p v-else-if="jobs.length === 0" class="message-empty">No failed email jobs.</p>
    <template v-else>
      <ul class="message-detail-list">
        <li v-for="job in jobs" :key="job.id" class="message-detail-card">
          <p class="message-meta-line">
            <span class="message-sender">{{ job.purpose }}</span>
            <span class="badge badge-guest">{{ job.state }}</span>
            <span>Attempts: {{ job.attempts }}</span>
            <span>Updated: {{ formatUtcTimestamp(job.updatedAt) }}</span>
          </p>
          <p v-if="job.lastError" class="message-error">Last error: {{ job.lastError }}</p>
          <p v-if="job.skipReason" class="message-help">Skipped: {{ job.skipReason }}</p>
          <form class="message-inline-form" @submit.prevent="retryJob(job)">
            <button type="submit" class="btn btn-outline" :disabled="isRetrying(job.id)">
              {{ isRetrying(job.id) ? "Retrying..." : "Retry" }}
            </button>
          </form>
          <p v-if="retryErrors[job.id]" class="message-error" role="alert">
            {{ retryErrors[job.id] }}
          </p>
        </li>
      </ul>
      <nav class="message-pagination" aria-label="Email job pagination">
        <button
          type="button"
          class="btn btn-outline"
          :disabled="!hasPrevious || loading"
          @click="goPrevious"
        >
          Previous
        </button>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="!hasNext || loading"
          @click="goNext"
        >
          Next
        </button>
      </nav>
    </template>
  </div>
</template>
