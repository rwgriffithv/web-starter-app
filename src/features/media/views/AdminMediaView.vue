<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type BackgroundDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import BackgroundUploader from "../components/BackgroundUploader.vue";
import ClearBackgroundForm from "../components/ClearBackgroundForm.vue";
import MediaBackground, { type BackgroundPollTarget } from "../components/MediaBackground.vue";
import MediaSettingsForm from "../components/MediaSettingsForm.vue";
import { fetchAdminMediaPage } from "../api";
import type { AdminMediaPageData, MediaBackgroundRef } from "../types";
import { PICKER_ACCEPT } from "../uploadErrors";

const data = ref<AdminMediaPageData | null>(null);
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

function buildBackgroundView(
  background: MediaBackgroundRef | null,
  scope: MediaUrlScope,
): BackgroundDeliveryView | null {
  if (!background) return null;
  const view = buildMediaDelivery(background.manifest, {
    fileUrl: mediaFileUrlBuilder(scope, background.mediaId),
    sizes: "100vw",
    alt: "",
    loading: "eager",
    decoding: "async",
  });
  if (view.kind === "image") return view.picture ? view : null;
  if (view.kind === "video") return view;
  return null;
}

const homeView = computed<BackgroundDeliveryView | null>(() =>
  buildBackgroundView(data.value?.homeBackground ?? null, { visibility: "public" }),
);

const adminScope = computed<MediaUrlScope | null>(() => {
  const background = data.value?.adminBackground;
  if (!background || !background.capability) return null;
  return { visibility: "private", capability: background.capability };
});

const adminView = computed<BackgroundDeliveryView | null>(() => {
  const scope = adminScope.value;
  if (!scope) return null;
  return buildBackgroundView(data.value?.adminBackground ?? null, scope);
});

const homePoll = computed<BackgroundPollTarget | undefined>(() => {
  const background = data.value?.homeBackground;
  if (!background) return undefined;
  return { mediaId: background.mediaId, urlScope: { visibility: "public" } };
});

const adminPoll = computed<BackgroundPollTarget | undefined>(() => {
  const background = data.value?.adminBackground;
  const scope = adminScope.value;
  if (!background || !scope) return undefined;
  return { mediaId: background.mediaId, urlScope: scope };
});
</script>

<template>
  <PageHeader title="Media" description="Backgrounds, media library, and media server limits." />
  <p v-if="loading && data === null" class="admin-note">Loading media…</p>
  <div v-else-if="error && data === null" class="media-admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="load">Retry</button>
  </div>
  <div v-else-if="data" class="media-admin-body">
    <section class="media-admin-section">
      <h3>Home Page Background</h3>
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
      <h3>Admin Background</h3>
      <p class="media-admin-copy">
        Private media: each admin render requests a short-lived
        <code>media_read_reference</code> capability for this reference. One grant covers every
        image, video, audio, and poster derivative of the asset. Uploads are stored as private; the
        same bytes can still be public if a public reference to them exists.
      </p>
      <MediaBackground v-if="adminView" :view="adminView" variant="preview" :poll="adminPoll" />
      <BackgroundUploader
        target="admin"
        :accept="PICKER_ACCEPT"
        :initial-browse="data.adminPicker.data"
        :initial-browse-unavailable="data.adminPicker.unavailable"
        :initial-tags="data.pickerTags.data"
        :initial-tags-unavailable="data.pickerTags.unavailable"
        @changed="load"
      />
      <ClearBackgroundForm
        v-if="data.adminBackground"
        target="admin"
        label="Remove admin background"
        @changed="load"
      />
    </section>

    <section class="media-admin-section media-admin-section-divider">
      <h3>Media Library</h3>
      <p class="media-admin-copy">
        Browse and manage separate Public and Private library tabs, upload with one bounded
        <code>media_upload</code> capability, and organize references with namespace-scoped tags.
      </p>
      <RouterLink to="/admin/media/library" class="btn btn-outline">
        Open media library
      </RouterLink>
    </section>

    <section class="media-admin-section media-admin-section-divider">
      <h3>Media Server Limits</h3>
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
  max-width: 720px;
}
.media-admin-section h3 {
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 0.25rem;
}
.media-admin-section-divider {
  margin-top: 2rem;
  border-top: 1px solid var(--color-border);
  padding-top: 1.5rem;
}
.media-admin-copy {
  font-size: 0.8rem;
  color: var(--color-muted);
  margin-bottom: 0.75rem;
}
.media-admin-unavailable {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
}
</style>
