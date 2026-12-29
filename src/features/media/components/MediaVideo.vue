<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import type { ImageFetchPriority, VideoDeliveryView } from "@/lib/media-delivery";
import MediaPicture from "./MediaPicture.vue";

const props = withDefaults(
  defineProps<{
    view: VideoDeliveryView;
    variant?: "background" | "player";
    label?: string;
    showStatus?: boolean;
    statusClassName?: string | undefined;
    posterFetchPriority?: ImageFetchPriority | undefined;
  }>(),
  {
    variant: "player",
    showStatus: true,
  },
);

const hydrated = ref(false);
onMounted(() => {
  hydrated.value = true;
});

const sourceSignature = computed(() =>
  props.view.sources.map((source) => `${source.variant}:${source.file}:${source.type}`).join("|"),
);

interface VideoInteraction {
  signature: string;
  posterDismissed: boolean;
  errored: boolean;
}

const interaction = ref<VideoInteraction>({
  signature: sourceSignature.value,
  posterDismissed: false,
  errored: false,
});

const interactionCurrent = computed(() => interaction.value.signature === sourceSignature.value);
const posterDismissed = computed(() =>
  interactionCurrent.value ? interaction.value.posterDismissed : false,
);
const errored = computed(() => (interactionCurrent.value ? interaction.value.errored : false));
const hasSources = computed(() => props.view.sources.length > 0);
const isBackground = computed(() => props.variant === "background");

function updateInteraction(
  patch: Partial<Pick<VideoInteraction, "posterDismissed" | "errored">>,
): void {
  const current = interactionCurrent.value
    ? interaction.value
    : { signature: sourceSignature.value, posterDismissed: false, errored: false };
  interaction.value = {
    signature: sourceSignature.value,
    posterDismissed: patch.posterDismissed ?? current.posterDismissed,
    errored: patch.errored ?? current.errored,
  };
}

const overlayVisible = computed(
  () =>
    props.view.poster !== null &&
    (errored.value || (hydrated.value && hasSources.value && !posterDismissed.value)),
);

const message = computed<string | null>(() => {
  if (props.view.status === "processing") return props.showStatus ? "Processing video…" : null;
  if (props.view.status === "failed") return props.showStatus ? "Video processing failed." : null;
  if (errored.value)
    return isBackground.value && !props.showStatus ? null : "Video playback failed.";
  if (props.view.hasPending) {
    return props.showStatus ? "Optimizing additional video formats…" : null;
  }
  return null;
});

const rootClassName = computed(() =>
  ["media-video", isBackground.value ? "media-video-background" : "media-video-player"].join(" "),
);

const statusClass = computed(() =>
  ["media-status", props.statusClassName]
    .filter((value): value is string => Boolean(value))
    .join(" "),
);
</script>

<template>
  <div :class="rootClassName">
    <video
      v-if="hasSources"
      :key="sourceSignature"
      :controls="!isBackground"
      :autoplay="isBackground"
      :muted="isBackground"
      :loop="isBackground"
      playsinline
      :preload="isBackground ? 'auto' : 'metadata'"
      :poster="props.view.posterJpegUrl ?? undefined"
      :width="props.view.width ?? undefined"
      :height="props.view.height ?? undefined"
      :aria-hidden="isBackground ? 'true' : undefined"
      :aria-label="!isBackground && props.label ? props.label : undefined"
      @play="updateInteraction({ posterDismissed: true })"
      @focus="updateInteraction({ posterDismissed: true })"
      @pointerdown="updateInteraction({ posterDismissed: true })"
      @error="updateInteraction({ errored: true, posterDismissed: false })"
    >
      <source
        v-for="source in props.view.sources"
        :key="`${source.variant}:${source.file}`"
        :src="source.url"
        :type="source.type"
      />
    </video>

    <template v-if="props.view.poster">
      <div
        v-if="hasSources"
        class="media-video-poster"
        :data-hydrated="hydrated ? 'true' : 'false'"
        :data-visible="overlayVisible ? 'true' : 'false'"
        aria-hidden="true"
      >
        <MediaPicture
          :picture="props.view.poster"
          alt=""
          loading="eager"
          decoding="async"
          :fetch-priority="props.posterFetchPriority"
        />
      </div>
      <div
        v-else
        class="media-video-poster media-video-poster-static"
        data-hydrated="true"
        data-visible="true"
        aria-hidden="true"
      >
        <MediaPicture
          :picture="props.view.poster"
          alt=""
          loading="eager"
          decoding="async"
          :fetch-priority="props.posterFetchPriority"
        />
      </div>
    </template>

    <p v-if="message" :class="statusClass" role="status">{{ message }}</p>
  </div>
</template>
