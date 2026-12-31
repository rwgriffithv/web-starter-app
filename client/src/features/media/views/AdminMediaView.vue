<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import { buildBackgroundView } from "@/lib/background";
import type { BackgroundDeliveryView } from "@/lib/media-delivery";
import BackgroundUploader from "../components/BackgroundUploader.vue";
import ClearBackgroundForm from "../components/ClearBackgroundForm.vue";
import MediaBackground, { type BackgroundPollTarget } from "@/components/media/MediaBackground.vue";
import MediaSettingsForm from "../components/MediaSettingsForm.vue";
import { fetchAdminMediaPage } from "../api";
import { useAdminBackgroundStore } from "../store";
import type { AdminMediaPageData } from "../types";
import { PICKER_ACCEPT } from "../uploadErrors";

const data = ref<AdminMediaPageData | null>(null);
const adminBackground = useAdminBackgroundStore();
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

async function load(): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  controller = new AbortController();
  if (data.value === null) loading.value = true;
  try {
    const result = await fetchAdminMediaPage(controller.signal);
    if (disposed || id !== requestId) return;
    data.value = result;
    error.value = null;
  } catch {
    if (disposed || id !== requestId) return;
    if (data.value === null) {
      error.value = "The media page could not be loaded right now.";
    }
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});

function reloadAdminBackground(): void {
  void load();
  void adminBackground.load();
}

const homeView = computed<BackgroundDeliveryView | null>(() => {
  const background = data.value?.homeBackground;
  if (!background) return null;
  return buildBackgroundView(background.manifest, background.mediaId, { visibility: "public" });
});

const homePoll = computed<BackgroundPollTarget | undefined>(() => {
  const background = data.value?.homeBackground;
  if (!background) return undefined;
  return { mediaId: background.mediaId, urlScope: { visibility: "public" } };
});
</script>

<template>
  <PageHeader title="Media" description="Backgrounds, media library, and media server limits." />
  <p v-if="loading && data === null" class="admin-note">Loading media…</p>
  <div v-else-if="error && data === null" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="load">Retry</button>
  </div>
  <div v-else-if="data" class="media-admin-body">
    <section class="media-admin-section">
      <h2>Home Page Background</h2>
      <p class="media-admin-copy">
        Public media: every visitor sees it. Images use AVIF/WebP/JPEG sources; videos are muted and
        delivered as modern WebM/MP4 derivatives.
      </p>
      <MediaBackground
        v-if="homeView && data.homeBackground"
        :view="homeView"
        variant="preview"
        :poll="homePoll"
      />
      <BackgroundUploader
        target="home"
        :accept="PICKER_ACCEPT"
        :upload-timeout-ms="data.uploadTimeoutMs"
        :initial-browse="data.homePicker.data"
        :initial-browse-unavailable="data.homePicker.unavailable"
        :initial-tags="data.pickerTags.data"
        :initial-tags-unavailable="data.pickerTags.unavailable"
        @changed="load"
      />
      <ClearBackgroundForm
        v-if="data.homeBackground"
        target="home"
        label="Remove home background"
        @changed="load"
      />
    </section>

    <section class="media-admin-section media-admin-section-divider">
      <h2>Admin Background</h2>
      <p class="media-admin-copy">
        Choose public or private library media for the admin background. Each admin render requests
        a short-lived <code>media_read_reference</code> capability for this reference, which covers
        every image, video, audio, and poster derivative of the asset. Uploads here are stored as
        private. A selected public asset keeps visibility public and can remain anonymously
        reachable at its public media URL while it is live.
      </p>
      <MediaBackground
        v-if="adminBackground.view"
        :view="adminBackground.view"
        variant="preview"
        :poll="adminBackground.poll"
      />
      <BackgroundUploader
        target="admin"
        :accept="PICKER_ACCEPT"
        :upload-timeout-ms="data.uploadTimeoutMs"
        :initial-browse="data.adminPicker.data"
        :initial-browse-unavailable="data.adminPicker.unavailable"
        :initial-tags="data.pickerTags.data"
        :initial-tags-unavailable="data.pickerTags.unavailable"
        @changed="reloadAdminBackground"
      />
      <ClearBackgroundForm
        v-if="adminBackground.background"
        target="admin"
        label="Remove admin background"
        @changed="reloadAdminBackground"
      />
    </section>

    <section class="media-admin-section media-admin-section-divider">
      <h2>Media Library</h2>
      <p class="media-admin-copy">
        Browse and manage separate Public and Private library tabs, upload with one bounded
        <code>media_upload</code> capability, and organize references with namespace-scoped tags.
      </p>
      <RouterLink to="/admin/media/library" class="btn btn-outline">
        Open media library
      </RouterLink>
    </section>

    <section class="media-admin-section media-admin-section-divider">
      <h2>Media Server Limits</h2>
      <p class="media-admin-copy">
        Per-IP rate limits, upload size, storage quota, image transform slots, and bounded
        video/audio transcode workers and queues.
      </p>
      <MediaSettingsForm
        v-if="data.mediaSettings"
        :media-settings="data.mediaSettings"
        @changed="load"
      />
      <p v-else class="media-admin-copy">
        Media service unavailable. Start it with <code>npm run media:dev</code> to edit these
        limits.
      </p>
    </section>
  </div>
</template>

<style scoped>
.media-admin-body {
  max-width: 56rem;
}
.media-admin-section h2 {
  font-size: var(--text-base);
  font-weight: 600;
  margin-bottom: var(--space-1);
}
.media-admin-section-divider {
  margin-top: var(--space-6);
  padding-top: var(--space-5);
  border-top: 1px solid var(--color-border);
}
.media-admin-copy {
  margin-bottom: var(--space-3);
  color: var(--color-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
}
</style>
