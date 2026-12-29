<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type BackgroundDeliveryView,
  type ImageFetchPriority,
  type MediaUrlScope,
  type VideoDeliveryView,
} from "@/lib/media-delivery";
import { useMediaDerivativePoll } from "../composables/useMediaDerivativePoll";
import MediaPicture from "./MediaPicture.vue";
import MediaVideo from "./MediaVideo.vue";

export interface BackgroundPollTarget {
  mediaId: string;
  urlScope: MediaUrlScope;
}

const props = withDefaults(
  defineProps<{
    view: BackgroundDeliveryView;
    variant?: "page" | "preview";
    poll?: BackgroundPollTarget | undefined;
  }>(),
  {
    variant: "page",
  },
);

const preview = computed(() => props.variant === "preview");
const className = computed(() => (preview.value ? "media-background-preview" : "media-background"));
const showStatus = computed(() => preview.value);
const statusClassName = computed(() =>
  preview.value ? "media-background-preview-status" : undefined,
);
// Only a full-page background is an LCP candidate; previews keep default priority.
const backgroundFetchPriority = computed<ImageFetchPriority | undefined>(() =>
  preview.value ? undefined : "high",
);

const polled = ref<BackgroundDeliveryView | null>(null);
const liveView = computed(() => polled.value ?? props.view);

watch(
  () => props.view,
  () => {
    polled.value = null;
  },
);

const videoView = computed<VideoDeliveryView | null>(() =>
  liveView.value.kind === "video" ? liveView.value : null,
);

useMediaDerivativePoll({
  pending: () =>
    Boolean(props.poll) && liveView.value.kind === "video" && liveView.value.hasPending,
  assetIds: () => {
    const poll = props.poll;
    const view = liveView.value;
    return poll && view.kind === "video" && view.hasPending ? [poll.mediaId] : [];
  },
  source: () => (props.poll?.urlScope.visibility === "public" ? "home-background" : "admin"),
  onManifests: (manifests) => {
    const poll = props.poll;
    const currentView = liveView.value;
    if (!poll || currentView.kind !== "video" || !currentView.hasPending) return;
    const manifest = manifests.find((item) => item.assetId === poll.mediaId);
    if (!manifest || manifest.kind !== "video") return;
    const nextView = buildMediaDelivery(manifest, {
      fileUrl: mediaFileUrlBuilder(poll.urlScope, manifest.assetId),
      sizes: "100vw",
      alt: "",
      loading: "eager",
      decoding: "async",
    });
    if (nextView.kind === "video") {
      polled.value = nextView;
    }
  },
});
</script>

<template>
  <div :class="className" aria-hidden="true">
    <template v-if="liveView.kind === 'image'">
      <MediaPicture
        v-if="liveView.picture"
        :picture="liveView.picture"
        alt=""
        loading="eager"
        decoding="async"
        :fetch-priority="backgroundFetchPriority"
        class="media-background-picture"
      />
    </template>
    <template v-else>
      <MediaVideo
        v-if="videoView"
        :view="videoView"
        variant="background"
        class="media-background-video"
        :show-status="showStatus"
        :status-class-name="statusClassName"
        :poster-fetch-priority="backgroundFetchPriority"
      />
    </template>
    <div class="media-background-overlay" />
  </div>
</template>
