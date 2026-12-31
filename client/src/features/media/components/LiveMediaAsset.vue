<script setup lang="ts">
import { ref, watch } from "vue";
import {
  buildMediaDelivery,
  mediaFileUrlBuilder,
  type AudioDeliveryView,
  type MediaUrlScope,
  type VideoDeliveryView,
} from "@/lib/media-delivery";
import type { MediaManifest } from "@/lib/media-manifest";
import { useMediaDerivativePoll } from "@/composables/useMediaDerivativePoll";
import MediaVideo from "@/components/media/MediaVideo.vue";
import DerivativeDetails from "./DerivativeDetails.vue";
import MediaAudio from "./MediaAudio.vue";

const props = defineProps<{
  initialManifest: MediaManifest;
  initialView: VideoDeliveryView | AudioDeliveryView;
  urlScope: MediaUrlScope;
  sizes: string;
}>();

const manifest = ref<MediaManifest>(props.initialManifest);
const view = ref<VideoDeliveryView | AudioDeliveryView>(props.initialView);

watch(
  () => [props.initialManifest, props.initialView] as const,
  ([nextManifest, nextView]) => {
    manifest.value = nextManifest;
    view.value = nextView;
  },
);

useMediaDerivativePoll({
  pending: () => view.value.hasPending,
  assetIds: () => (view.value.hasPending ? [manifest.value.assetId] : []),
  source: "admin",
  onManifests: (manifests) => {
    const current = view.value;
    if (!current.hasPending) return;
    const nextManifest = manifests.find((item) => item.assetId === manifest.value.assetId);
    if (!nextManifest) return;
    const nextView = buildMediaDelivery(nextManifest, {
      fileUrl: mediaFileUrlBuilder(props.urlScope, nextManifest.assetId),
      sizes: props.sizes,
      alt: nextManifest.originalName,
      loading: "eager",
    });
    if (current.kind === "video" && nextView.kind === "video") {
      manifest.value = nextManifest;
      view.value = nextView;
    } else if (current.kind === "audio" && nextView.kind === "audio") {
      manifest.value = nextManifest;
      view.value = nextView;
    }
  },
});
</script>

<template>
  <MediaVideo
    v-if="view.kind === 'video'"
    :view="view"
    variant="player"
    :label="manifest.originalName"
    class="media-detail-video"
  />
  <MediaAudio v-else :view="view" :label="manifest.originalName" class="media-detail-audio" />
  <DerivativeDetails :manifest="manifest" :view="view" />
</template>
