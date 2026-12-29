<script setup lang="ts">
import { onBeforeUnmount, ref, useId } from "vue";
import { Upload, type DetailedError } from "tus-js-client";
import { ApiError } from "../api";
import type { MediaVisibility } from "@/lib/media-manifest";
import {
  finalizeLibraryUpload,
  requestUploadCapability,
  type BackgroundUploadErrorKind,
} from "../api";
import {
  LIBRARY_ACCEPT,
  errorCodeFromBody,
  friendlyLibraryUploadError,
  validateAndClassifyLibraryFile,
  type MediaKindHint,
} from "../uploadErrors";

const TTL_SECONDS = 900;
const DEFAULT_MAX_PARALLEL = 3;
const uploadInputId = useId();

const props = withDefaults(
  defineProps<{
    visibility?: MediaVisibility;
    maxParallel?: number;
  }>(),
  {
    visibility: "private",
    maxParallel: DEFAULT_MAX_PARALLEL,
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
}

const rows = ref<UploadRow[]>([]);
const queue: UploadJob[] = [];
let activeCount = 0;
let nextId = 1;
let alive = true;
const activeUploaders = new Set<Upload>();
const controllers = new Set<AbortController>();

function normalizeMaxParallel(value: number): number {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_PARALLEL;
}
const parallelLimit = normalizeMaxParallel(props.maxParallel);

onBeforeUnmount(() => {
  alive = false;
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

async function runJob(job: UploadJob): Promise<void> {
  const { id, file, kind } = job;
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
    if (!alive) return;
  } catch (error) {
    if (!alive) return;
    setRowState(id, { status: "error", error: capabilityErrorText(error) });
    return;
  } finally {
    controllers.delete(controller);
  }

  if (file.size > capability.maxBytes) {
    setRowState(id, {
      status: "error",
      error: "The file is larger than the current upload limit.",
    });
    return;
  }

  setRowState(id, { status: "uploading", progress: 0 });
  let uploader: Upload | null = null;
  try {
    await new Promise<void>((resolve) => {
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
          if (!alive) {
            resolve();
            return;
          }
          const assetId = lastResponse.getHeader("x-media-asset-id");
          if (!assetId) {
            setRowState(id, {
              status: "error",
              error: "The media service did not return the created asset.",
            });
            resolve();
            return;
          }
          setRowState(id, { status: "finalizing" });
          const finalizeController = new AbortController();
          controllers.add(finalizeController);
          try {
            await finalizeLibraryUpload(assetId, props.visibility, finalizeController.signal);
            if (!alive) {
              resolve();
              return;
            }
            removeRow(id);
            emit("changed");
            resolve();
          } catch (error) {
            if (!alive) {
              resolve();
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
            resolve();
          } finally {
            controllers.delete(finalizeController);
          }
        },
        onError(uploadError) {
          if (!alive) {
            resolve();
            return;
          }
          const code = uploadErrorCode(uploadError);
          setRowState(id, {
            status: "error",
            error: friendlyLibraryUploadError(code, props.visibility),
          });
          resolve();
        },
      });
      activeUploaders.add(uploader);
      uploader.start();
    });
  } finally {
    if (uploader) activeUploaders.delete(uploader);
  }
}

function pump(): void {
  while (alive && activeCount < parallelLimit && queue.length > 0) {
    const job = queue.shift();
    if (!job) break;
    activeCount += 1;
    void runJob(job)
      .catch(() => {
        setRowState(job.id, {
          status: "error",
          error: "The upload could not be completed. Try again.",
        });
      })
      .finally(() => {
        activeCount -= 1;
        pump();
      });
  }
}

function enqueue(files: File[]): void {
  const nextRows: UploadRow[] = [];
  for (const file of files) {
    const id = nextId;
    nextId += 1;
    const classified = validateAndClassifyLibraryFile(file);
    if ("error" in classified) {
      nextRows.push({ id, name: file.name, status: "error", error: classified.error });
      continue;
    }
    nextRows.push({ id, name: file.name, status: "queued" });
    queue.push({ id, file, kind: classified.kind });
  }
  if (nextRows.length === 0) return;
  rows.value = [...rows.value, ...nextRows];
  pump();
}

function handleFiles(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length > 0) enqueue(files);
}
</script>

<template>
  <div class="library-uploader">
    <div class="form-field">
      <label :for="uploadInputId">Select media files</label>
      <input
        :id="uploadInputId"
        type="file"
        :accept="LIBRARY_ACCEPT"
        multiple
        @change="handleFiles"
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
