<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { ApiError } from "../api";
import PageHeader from "@/components/layout/PageHeader.vue";
import NotFoundView from "@/components/ui/NotFoundView.vue";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import DerivativeDetails from "../components/DerivativeDetails.vue";
import LiveMediaAsset from "../components/LiveMediaAsset.vue";
import MediaAudio from "../components/MediaAudio.vue";
import MediaPicture from "../components/MediaPicture.vue";
import MediaVideo from "../components/MediaVideo.vue";
import { fetchAdminMediaAsset } from "../api";
import type { MediaAssetDetailData } from "../types";

const DETAIL_SIZES = "(max-width: 960px) 100vw, 960px";

const route = useRoute();
const detail = ref<MediaAssetDetailData | null>(null);
const loading = ref(true);
const notFound = ref(false);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

const assetId = computed(() => {
  const raw = route.params.id;
  return typeof raw === "string" ? raw : "";
});

function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return "—";
  return `${(durationMs / 1000).toFixed(1)} s`;
}

async function load(id: string): Promise<void> {
  const currentId = requestId + 1;
  requestId = currentId;
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  error.value = null;
  notFound.value = false;
  detail.value = null;
  if (!MEDIA_ID_PATTERN.test(id)) {
    notFound.value = true;
    loading.value = false;
    return;
  }
  try {
    const result = await fetchAdminMediaAsset(id, controller.signal);
    if (disposed || currentId !== requestId) return;
    if (result === null) {
      notFound.value = true;
      return;
    }
    detail.value = result;
  } catch (caught) {
    if (disposed || currentId !== requestId) return;
    if (caught instanceof ApiError && caught.status === 404) {
      notFound.value = true;
    } else {
      error.value = "The media service is unavailable. Try again shortly.";
    }
  } finally {
    if (!disposed && currentId === requestId) loading.value = false;
  }
}

watch(
  assetId,
  (id) => {
    void load(id);
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});

const visibilityLabel = computed(() =>
  detail.value?.visibility === "public" ? "Public" : "Private",
);

const urlScope = computed<MediaUrlScope | null>(() => {
  const current = detail.value;
  if (!current) return null;
  if (current.visibility === "public") return { visibility: "public" };
  if (!current.capability) return null;
  return { visibility: "private", capability: current.capability };
});

const view = computed<MediaDeliveryView | null>(() => {
  const current = detail.value;
  const scope = urlScope.value;
  if (!current || !scope) return null;
  return buildMediaDelivery(current.manifest, {
    fileUrl: mediaFileUrlBuilder(scope, current.assetId),
    sizes: DETAIL_SIZES,
    alt: current.manifest.originalName,
    loading: "eager",
  });
});
</script>

<template>
  <NotFoundView v-if="notFound" />
  <template v-else>
    <PageHeader title="Media Asset" description="Private asset detail." />
    <p class="media-asset-back">
      <RouterLink to="/admin/media/library">← Back to library</RouterLink>
    </p>
    <p v-if="loading && !detail" class="admin-note">Loading media asset…</p>
    <p v-else-if="error" class="media-asset-error">{{ error }}</p>
    <template v-else-if="detail">
      <p v-if="!view" class="media-asset-error">
        {{ visibilityLabel }} media is unavailable. The capability or media service could not be
        reached.
      </p>
      <template v-else-if="view.kind === 'image'">
        <MediaPicture
          v-if="view.picture"
          :picture="view.picture"
          :alt="detail.manifest.originalName"
          :loading="view.loading"
          :decoding="view.decoding"
          class="media-detail-picture"
        />
        <p v-else class="media-asset-muted">No image delivery plan is available for this asset.</p>
        <DerivativeDetails :manifest="detail.manifest" :view="view" />
      </template>
      <template v-else-if="view.kind === 'video' || view.kind === 'audio'">
        <template v-if="view.hasPending && urlScope">
          <LiveMediaAsset
            :key="detail.assetId"
            :initial-manifest="detail.manifest"
            :initial-view="view"
            :url-scope="urlScope"
            :sizes="DETAIL_SIZES"
          />
        </template>
        <template v-else>
          <MediaVideo
            v-if="view.kind === 'video'"
            :view="view"
            variant="player"
            :label="detail.manifest.originalName"
            class="media-detail-video"
          />
          <MediaAudio
            v-else
            :view="view"
            :label="detail.manifest.originalName"
            class="media-detail-audio"
          />
          <DerivativeDetails :manifest="detail.manifest" :view="view" />
        </template>
      </template>
      <p v-else class="media-asset-download">
        <a :href="view.url">Download {{ view.originalName }}</a>
      </p>

      <dl class="media-asset-meta">
        <dt>Asset</dt>
        <dd><code>{{ detail.assetId }}</code></dd>
        <dt>Type</dt>
        <dd>
          {{ detail.manifest.kind }} · {{ detail.manifest.mime }} · {{ detail.manifest.size }} bytes
        </dd>
        <dt>Dimensions</dt>
        <dd>
          {{
            detail.manifest.width !== null && detail.manifest.height !== null
              ? `${detail.manifest.width}×${detail.manifest.height}`
              : "—"
          }}
        </dd>
        <dt>Duration</dt>
        <dd>{{ formatDuration(detail.manifest.durationMs) }}</dd>
        <dt>Library key</dt>
        <dd><code>{{ detail.key }}</code></dd>
        <dt>Visibility</dt>
        <dd>{{ visibilityLabel }}</dd>
        <dt>Tags</dt>
        <dd>
          {{ detail.tags.length === 0 ? "None" : detail.tags.map((tag) => tag.name).join(", ") }}
        </dd>
      </dl>
    </template>
  </template>
</template>

<style scoped>
.media-asset-back {
  margin-bottom: var(--space-4);
  font-size: var(--text-sm);
}
.media-asset-error {
  font-size: var(--text-sm);
  color: var(--color-error);
}
.media-asset-muted {
  font-size: var(--text-sm);
  color: var(--color-muted);
}
.media-asset-download {
  font-size: var(--text-sm);
}
.media-asset-meta {
  margin-top: var(--space-5);
  font-size: var(--text-sm);
}
.media-asset-meta dt {
  color: var(--color-muted);
}
</style>
