<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { adminErrorMessage, fetchAdminMessageGcStatus, runAdminMessageGc } from "../admin-api";
import {
  formatUtcTimestamp,
  UNRECOGNIZED_MESSAGE,
  type GcResult,
  type GcRun,
} from "../admin-types";
import { isAbortError } from "../errors";

const props = withDefaults(
  defineProps<{
    confirm?: (message: string) => boolean;
    pollIntervalMs?: number;
  }>(),
  {
    confirm: (message: string) => window.confirm(message),
    pollIntervalMs: 1500,
  },
);
const emit = defineEmits<{ completed: [] }>();

const GC_COUNT_FIELDS: ReadonlyArray<{ key: keyof GcResult; label: string }> = [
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

const run = ref<GcRun | null>(null);
const loading = ref(true);
const triggering = ref(false);
const polling = ref(false);
const actionState = ref<ActionState | null>(null);
const statusError = ref<string | null>(null);

const completedRunIds = new Set<string>();
const activeControllers = new Set<AbortController>();
let generation = 0;
let disposed = false;
let pollTimer: ReturnType<typeof setTimeout> | null = null;

const pollInterval = computed(() => {
  const raw = props.pollIntervalMs;
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1500;
});

const triggerDisabled = computed(
  () => loading.value || triggering.value || run.value?.state === "running",
);

const triggerLabel = computed(() => {
  if (loading.value) return "Loading cleanup status...";
  if (triggering.value) return "Starting cleanup...";
  if (run.value?.state === "running") return "Cleanup running...";
  return "Run cleanup";
});

const runCopy = computed<string | null>(() => {
  const current = run.value;
  if (!current) return null;
  if (current.state === "running") {
    return "Cleanup is running in the message service. Status refreshes automatically.";
  }
  if (current.state === "completed") return "Cleanup completed.";
  if (current.state === "failed") {
    return "Cleanup failed before finishing. Review the run status and run cleanup again.";
  }
  return "Cleanup was interrupted before finishing (for example, during a service restart). You can run cleanup again.";
});

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function beginController(): AbortController {
  const controller = new AbortController();
  activeControllers.add(controller);
  return controller;
}

function finishController(controller: AbortController): void {
  activeControllers.delete(controller);
}

function schedulePoll(): void {
  clearPollTimer();
  if (disposed || run.value?.state !== "running") return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    void pollOnce();
  }, pollInterval.value);
}

function observeRun(nextRun: GcRun | null, token: number): void {
  if (disposed || token !== generation) return;
  run.value = nextRun;
  actionState.value = null;
  statusError.value = null;
  clearPollTimer();
  if (nextRun === null) return;
  if (nextRun.state === "running") {
    schedulePoll();
    return;
  }
  if (nextRun.state === "completed" && !completedRunIds.has(nextRun.runId)) {
    completedRunIds.add(nextRun.runId);
    emit("completed");
  }
}

async function pollOnce(): Promise<void> {
  if (disposed) return;
  const token = ++generation;
  const controller = beginController();
  polling.value = true;
  try {
    const nextRun = await fetchAdminMessageGcStatus(controller.signal);
    if (disposed || token !== generation) return;
    observeRun(nextRun, token);
  } catch (error) {
    if (disposed || token !== generation || isAbortError(error)) return;
    statusError.value = adminErrorMessage(error, "gc");
  } finally {
    finishController(controller);
    if (!disposed && token === generation) polling.value = false;
  }
}

async function loadStatus(showLoading = true): Promise<void> {
  if (disposed) return;
  const token = ++generation;
  clearPollTimer();
  const controller = beginController();
  if (showLoading) loading.value = true;
  polling.value = !showLoading;
  statusError.value = null;
  try {
    const nextRun = await fetchAdminMessageGcStatus(controller.signal);
    if (disposed || token !== generation) return;
    observeRun(nextRun, token);
  } catch (error) {
    if (disposed || token !== generation || isAbortError(error)) return;
    statusError.value = adminErrorMessage(error, "gc");
  } finally {
    finishController(controller);
    if (!disposed && token === generation) {
      if (showLoading) loading.value = false;
      polling.value = false;
    }
  }
}

async function probeAfterPostFailure(
  token: number,
  priorRunId: string | null,
): Promise<{ ok: true; run: GcRun | null } | { ok: false }> {
  const controller = beginController();
  try {
    const probe = await fetchAdminMessageGcStatus(controller.signal);
    if (disposed || token !== generation) return { ok: false };
    if (
      probe === null ||
      (priorRunId !== null && probe.runId === priorRunId && probe.state !== "running")
    ) {
      return { ok: true, run: null };
    }
    return { ok: true, run: probe };
  } catch (error) {
    if (disposed || token !== generation || isAbortError(error)) return { ok: false };
    return { ok: false };
  } finally {
    finishController(controller);
  }
}

function retryStatus(): void {
  if (disposed || loading.value || polling.value) return;
  void loadStatus(false);
}

async function onSubmit(): Promise<void> {
  if (triggerDisabled.value) return;
  if (
    !props.confirm(
      "Run message cleanup now? Cleanup runs asynchronously in the message service; this page will poll status until it finishes.",
    )
  ) {
    return;
  }
  const priorRunId = run.value?.runId ?? null;
  const token = ++generation;
  clearPollTimer();
  const controller = beginController();
  triggering.value = true;
  actionState.value = null;
  statusError.value = null;
  try {
    let outcome: Awaited<ReturnType<typeof runAdminMessageGc>>;
    try {
      outcome = await runAdminMessageGc(controller.signal);
    } catch (error) {
      if (disposed || token !== generation || isAbortError(error)) return;
      actionState.value = { success: false, error: adminErrorMessage(error, "gc") };
      return;
    }
    if (disposed || token !== generation) return;
    if (outcome.success) {
      observeRun(outcome.run, token);
      return;
    }
    if (outcome.probeStatus === true) {
      const probe = await probeAfterPostFailure(token, priorRunId);
      if (disposed || token !== generation) return;
      if (probe.ok && probe.run !== null) {
        observeRun(probe.run, token);
        return;
      }
    }
    actionState.value = { success: false, error: outcome.error ?? UNRECOGNIZED_MESSAGE };
  } finally {
    finishController(controller);
    if (!disposed && token === generation) triggering.value = false;
  }
}

onMounted(() => {
  void loadStatus();
});

onBeforeUnmount(() => {
  disposed = true;
  generation += 1;
  clearPollTimer();
  for (const controller of activeControllers) controller.abort();
  activeControllers.clear();
  loading.value = false;
  triggering.value = false;
  polling.value = false;
});
</script>

<template>
  <div>
    <p>
      Retention cleanup permanently purges soft-deleted or expired deliveries, old terminal email
      jobs, and unreferenced audiences past their retention window. Deliveries with pending or
      sending email jobs are skipped. Cleanup runs asynchronously in the message service and this
      page polls until the current run finishes.
    </p>
    <form @submit.prevent="onSubmit">
      <div class="form-actions">
        <button type="submit" class="btn btn-outline" :disabled="triggerDisabled">
          {{ triggerLabel }}
        </button>
      </div>
      <ActionMessage
        :state="actionState"
        :pending="triggering"
        pending-text="Starting message cleanup..."
      />
    </form>

    <p v-if="loading" class="message-loading" role="status">Loading cleanup status...</p>
    <template v-else>
      <div v-if="statusError" class="message-error" role="alert">
        <p>{{ statusError }}</p>
        <button type="button" class="btn btn-outline" :disabled="polling" @click="retryStatus">
          {{ polling ? "Checking status..." : "Retry status" }}
        </button>
      </div>

      <template v-if="run">
        <p
          v-if="runCopy"
          :class="run.state === 'failed' ? 'message-error' : 'message-notice'"
          :role="run.state === 'failed' ? 'alert' : 'status'"
        >
          {{ runCopy }}
        </p>
        <dl class="message-meta-list message-gc-result" aria-label="Cleanup status">
          <div class="message-gc-row">
            <dt>Run ID</dt>
            <dd>{{ run.runId }}</dd>
          </div>
          <div class="message-gc-row">
            <dt>Trigger</dt>
            <dd>{{ run.trigger }}</dd>
          </div>
          <div class="message-gc-row">
            <dt>State</dt>
            <dd>{{ run.state }}</dd>
          </div>
          <div class="message-gc-row">
            <dt>Started</dt>
            <dd>{{ formatUtcTimestamp(run.startedAt) }}</dd>
          </div>
          <div class="message-gc-row">
            <dt>Updated</dt>
            <dd>{{ formatUtcTimestamp(run.updatedAt) }}</dd>
          </div>
          <div class="message-gc-row">
            <dt>Finished</dt>
            <dd>
              {{ run.finishedAt === null ? "Not finished" : formatUtcTimestamp(run.finishedAt) }}
            </dd>
          </div>
          <div class="message-gc-row">
            <dt>Error code</dt>
            <dd>{{ run.errorCode ?? "None" }}</dd>
          </div>
          <div v-for="field in GC_COUNT_FIELDS" :key="field.key" class="message-gc-row">
            <dt>{{ field.label }}</dt>
            <dd>{{ run.result[field.key] }}</dd>
          </div>
        </dl>
      </template>
      <p v-else-if="!statusError" class="message-empty">No cleanup runs have been recorded yet.</p>
    </template>
  </div>
</template>
