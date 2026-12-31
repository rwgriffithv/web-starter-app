<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId } from "vue";
import { Upload, type DetailedError } from "tus-js-client";
import { ApiError } from "../api";
import type { MediaVisibility } from "@/lib/media-manifest";
import { finalizeLibraryUpload, requestUploadCapability } from "../api";
import {
  LIBRARY_ACCEPT,
  errorCodeFromBody,
  friendlyLibraryUploadError,
  validateAndClassifyLibraryFile,
  type MediaKindHint,
} from "../uploadErrors";
import { useTagDraft } from "../composables/useTagDraft";
import UploadTagEditor from "./UploadTagEditor.vue";

const TTL_SECONDS = 900;
const DEFAULT_MAX_PARALLEL = 3;
const uploadInputId = useId();

const props = withDefaults(
  defineProps<{
    visibility?: MediaVisibility;
    maxParallel?: number;
    uploadTimeoutMs?: number;
  }>(),
  {
    visibility: "private",
    maxParallel: DEFAULT_MAX_PARALLEL,
    uploadTimeoutMs: 600_000,
  },
);

const emit = defineEmits<{ changed: [] }>();

type UploadRowState =
  | { status: "queued" }
  | { status: "preparing" }
  | { status: "uploading"; progress: number }
  | { status: "finalizing" }
  | { status: "error"; error: string };

type UploadRow = { id: number; name: string } & UploadRowState;

interface UploadJob {
  id: number;
  file: File;
  kind: MediaKindHint;
  tagIds: string[];
  batchId: number;
}

type SelectionEntry =
  | { status: "rejected"; id: number; file: File; name: string; error: string }
  | { status: "accepted"; id: number; file: File; name: string; kind: MediaKindHint };

interface UploadBatch {
  id: number;
  unfinished: number;
  failed: boolean;
}

const rows = ref<UploadRow[]>([]);
const tagDraft = useTagDraft();
const selectionPending = ref(false);
const batchActive = ref(false);
const editorLocked = computed(() => selectionPending.value || batchActive.value);
const fileInputLocked = computed(
  () => selectionPending.value || batchActive.value || tagDraft.pending,
);
const queue: UploadJob[] = [];
let activeCount = 0;
let nextId = 1;
let nextBatchId = 1;
let currentBatch: UploadBatch | null = null;
let alive = true;
const activeUploaders = new Set<Upload>();
const controllers = new Set<AbortController>();
const uploadTimeouts = new Set<ReturnType<typeof setTimeout>>();

function normalizeMaxParallel(value: number): number {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_PARALLEL;
}
const parallelLimit = normalizeMaxParallel(props.maxParallel);

onBeforeUnmount(() => {
  alive = false;
  for (const timeoutId of uploadTimeouts) clearTimeout(timeoutId);
  uploadTimeouts.clear();
  for (const controller of controllers) controller.abort();
  controllers.clear();
  for (const uploader of activeUploaders) {
    try {
      uploader.abort(true);
    } catch {
      // Best-effort abort when leaving the page.
    }
  }
  activeUploaders.clear();
});

function rowStatusText(row: UploadRow): string {
  switch (row.status) {
    case "queued":
      return "Queued";
    case "preparing":
      return "Preparing";
    case "uploading":
      return `Uploading… ${row.progress}%`;
    case "finalizing":
      return "Publishing…";
    case "error":
      return row.error;
  }
}

function setRowState(id: number, state: UploadRowState): void {
  if (!alive) return;
  rows.value = rows.value.map((row): UploadRow => {
    if (row.id !== id) return row;
    switch (state.status) {
      case "queued":
        return { id: row.id, name: row.name, status: "queued" };
      case "preparing":
        return { id: row.id, name: row.name, status: "preparing" };
      case "uploading":
        return { id: row.id, name: row.name, status: "uploading", progress: state.progress };
      case "finalizing":
        return { id: row.id, name: row.name, status: "finalizing" };
      case "error":
        return { id: row.id, name: row.name, status: "error", error: state.error };
    }
  });
}

function setRowProgress(id: number, progress: number): void {
  if (!alive) return;
  rows.value = rows.value.map((row): UploadRow =>
    row.id === id && row.status === "uploading" ? { ...row, progress } : row,
  );
}

function removeRow(id: number): void {
  if (!alive) return;
  rows.value = rows.value.filter((row) => row.id !== id);
}

function isDetailedTusError(error: Error): error is DetailedError {
  return "originalResponse" in error && "originalRequest" in error;
}

function uploadErrorCode(error: Error): string | undefined {
  const body = isDetailedTusError(error) ? (error.originalResponse?.getBody() ?? "") : "";
  return errorCodeFromBody(body) ?? errorCodeFromBody(error.message);
}

function capabilityErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) return "The upload capability service is unavailable.";
    return friendlyLibraryUploadError(error.code, props.visibility);
  }
  return friendlyLibraryUploadError(undefined, props.visibility);
}

async function runJob(job: UploadJob): Promise<boolean> {
  const { id, file, kind, tagIds } = job;
  setRowState(id, { status: "preparing" });

  const controller = new AbortController();
  controllers.add(controller);
  let capability: Awaited<ReturnType<typeof requestUploadCapability>>;
  try {
    capability = await requestUploadCapability(
      {
        maxBytes: file.size,
        visibility: props.visibility,
        ...(kind === undefined ? {} : { kind }),
        ttl: TTL_SECONDS,
      },
      controller.signal,
    );
    if (!alive) return false;
  } catch (error) {
    if (!alive) return false;
    setRowState(id, { status: "error", error: capabilityErrorText(error) });
    return false;
  } finally {
    controllers.delete(controller);
  }

  if (file.size > capability.maxBytes) {
    setRowState(id, {
      status: "error",
      error: "The file is larger than the current upload limit.",
    });
    return false;
  }

  setRowState(id, { status: "uploading", progress: 0 });
  let uploader: Upload | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const clearUploadTimeout = (): void => {
    if (timeoutId === null) return;
    clearTimeout(timeoutId);
    uploadTimeouts.delete(timeoutId);
    timeoutId = null;
  };
  try {
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (succeeded: boolean): void => {
        if (settled) return;
        settled = true;
        clearUploadTimeout();
        resolve(succeeded);
      };
      uploader = new Upload(file, {
        endpoint: capability.uploadUrl,
        headers: { Authorization: `Upload ${capability.token}` },
        metadata: {
          filename: file.name,
          visibility: props.visibility,
          ...(kind === undefined ? {} : { kind }),
        },
        uploadSize: file.size,
        retryDelays: [0, 1000, 3000, 5000],
        removeFingerprintOnSuccess: true,
        onProgress(bytesSent, bytesTotal) {
          if (!alive) return;
          if (bytesTotal > 0) {
            setRowProgress(id, Math.round((bytesSent / bytesTotal) * 100));
          }
        },
        async onSuccess({ lastResponse }) {
          clearUploadTimeout();
          if (!alive) {
            finish(false);
            return;
          }
          const assetId = lastResponse.getHeader("x-media-asset-id");
          if (!assetId) {
            setRowState(id, {
              status: "error",
              error: "The media service did not return the created asset.",
            });
            finish(false);
            return;
          }
          setRowState(id, { status: "finalizing" });
          const finalizeController = new AbortController();
          controllers.add(finalizeController);
          try {
            await finalizeLibraryUpload(
              assetId,
              props.visibility,
              tagIds,
              finalizeController.signal,
            );
            if (!alive) {
              finish(false);
              return;
            }
            removeRow(id);
            emit("changed");
            finish(true);
          } catch (error) {
            if (!alive) {
              finish(false);
              return;
            }
            if (error instanceof ApiError) {
              setRowState(id, {
                status: "error",
                error: friendlyLibraryUploadError(error.code, props.visibility),
              });
              if (error.code === "finalize_timeout") emit("changed");
            } else {
              setRowState(id, {
                status: "error",
                error: "The upload finished but publishing it failed. Try the upload again.",
              });
            }
            finish(false);
          } finally {
            controllers.delete(finalizeController);
          }
        },
        onError(uploadError) {
          clearUploadTimeout();
          if (!alive) {
            finish(false);
            return;
          }
          const code = uploadErrorCode(uploadError);
          setRowState(id, {
            status: "error",
            error: friendlyLibraryUploadError(code, props.visibility),
          });
          finish(false);
        },
      });
      timeoutId = setTimeout(() => {
        if (timeoutId !== null) uploadTimeouts.delete(timeoutId);
        timeoutId = null;
        void uploader?.abort(true);
        if (alive) {
          setRowState(id, {
            status: "error",
            error:
              "The upload exceeded the server-enforced upload time limit. Refresh to check before retrying.",
          });
        }
        finish(false);
      }, props.uploadTimeoutMs);
      uploadTimeouts.add(timeoutId);
      activeUploaders.add(uploader);
      uploader.start();
    });
  } finally {
    clearUploadTimeout();
    if (uploader) activeUploaders.delete(uploader);
  }
}

function completeJob(job: UploadJob, succeeded: boolean): void {
  if (!alive) return;
  if (currentBatch === null || currentBatch.id !== job.batchId) return;
  currentBatch.unfinished -= 1;
  if (!succeeded) currentBatch.failed = true;
  if (currentBatch.unfinished > 0) return;
  const failed = currentBatch.failed;
  currentBatch = null;
  batchActive.value = false;
  if (!failed) tagDraft.reset([]);
}

function pump(): void {
  while (alive && activeCount < parallelLimit && queue.length > 0) {
    const job = queue.shift();
    if (!job) break;
    activeCount += 1;
    void runJob(job)
      .then((succeeded) => {
        completeJob(job, succeeded);
      })
      .catch(() => {
        setRowState(job.id, {
          status: "error",
          error: "The upload could not be completed. Try again.",
        });
        completeJob(job, false);
      })
      .finally(() => {
        activeCount -= 1;
        pump();
      });
  }
}

function selectionRow(entry: SelectionEntry): UploadRow {
  if (entry.status === "rejected") {
    return { id: entry.id, name: entry.name, status: "error", error: entry.error };
  }
  return { id: entry.id, name: entry.name, status: "queued" };
}

async function handleFiles(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length === 0 || fileInputLocked.value) return;

  const entries: SelectionEntry[] = [];
  for (const file of files) {
    const id = nextId;
    nextId += 1;
    const classified = validateAndClassifyLibraryFile(file);
    if ("error" in classified) {
      entries.push({
        status: "rejected",
        id,
        file,
        name: file.name,
        error: classified.error,
      });
    } else {
      entries.push({
        status: "accepted",
        id,
        file,
        name: file.name,
        kind: classified.kind,
      });
    }
  }

  const accepted = entries.filter(
    (entry): entry is Extract<SelectionEntry, { status: "accepted" }> =>
      entry.status === "accepted",
  );
  if (accepted.length === 0) {
    const rejectedRows = entries.map(selectionRow);
    if (rejectedRows.length > 0) rows.value = [...rows.value, ...rejectedRows];
    return;
  }

  selectionPending.value = true;
  let resolved = false;
  try {
    resolved = await tagDraft.commitInput();
  } finally {
    selectionPending.value = false;
  }
  if (!alive) return;
  if (!resolved) {
    const rejectedRows = entries.filter((entry) => entry.status === "rejected").map(selectionRow);
    if (rejectedRows.length > 0) rows.value = [...rows.value, ...rejectedRows];
    return;
  }

  const tagIds = tagDraft.tags.map((tag) => tag.id);
  const batchId = nextBatchId;
  nextBatchId += 1;
  const jobs: UploadJob[] = [];
  for (const entry of entries) {
    if (entry.status === "accepted") {
      jobs.push({
        id: entry.id,
        file: entry.file,
        kind: entry.kind,
        tagIds: [...tagIds],
        batchId,
      });
    }
  }
  const newRows = entries.map(selectionRow);
  rows.value = [...rows.value, ...newRows];
  currentBatch = {
    id: batchId,
    unfinished: jobs.length,
    failed: entries.some((entry) => entry.status === "rejected"),
  };
  batchActive.value = true;
  for (const job of jobs) queue.push(job);
  pump();
}

function onFilesChanged(event: Event): void {
  void handleFiles(event);
}
</script>

<template>
  <div class="library-uploader">
    <UploadTagEditor :draft="tagDraft" context="library" :disabled="editorLocked" />
    <div class="form-field">
      <label :for="uploadInputId">Select media files</label>
      <input
        :id="uploadInputId"
        type="file"
        :accept="LIBRARY_ACCEPT"
        multiple
        :disabled="fileInputLocked"
        @change="onFilesChanged"
      />
    </div>
    <ul v-if="rows.length > 0" class="library-uploader-rows">
      <li v-for="row in rows" :key="row.id" class="library-uploader-row">
        {{ row.name }} ·
        <span :class="{ 'library-uploader-row-error': row.status === 'error' }">
          {{ rowStatusText(row) }}
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.library-uploader {
  margin-bottom: var(--space-4);
}
.library-uploader-rows {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-2);
  font-size: var(--text-xs);
}
.library-uploader-row {
  color: var(--color-muted);
}
.library-uploader-row-error {
  color: var(--color-error);
}
</style>
