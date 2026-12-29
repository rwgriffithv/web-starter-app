<script setup lang="ts">
import { computed, ref } from "vue";
import type { AudioDeliveryView } from "@/lib/media-delivery";

const props = withDefaults(
  defineProps<{
    view: AudioDeliveryView;
    label?: string;
    showStatus?: boolean;
  }>(),
  {
    showStatus: true,
  },
);

const sourceSignature = computed(() =>
  props.view.sources.map((source) => `${source.variant}:${source.file}:${source.type}`).join("|"),
);

const interaction = ref<{ signature: string; errored: boolean }>({
  signature: sourceSignature.value,
  errored: false,
});
const errored = computed(() =>
  interaction.value.signature === sourceSignature.value ? interaction.value.errored : false,
);
const hasSources = computed(() => props.view.sources.length > 0);

const message = computed<string | null>(() => {
  if (props.view.status === "processing") return props.showStatus ? "Processing audio…" : null;
  if (props.view.status === "failed") return props.showStatus ? "Audio processing failed." : null;
  if (errored.value) return "Audio playback failed.";
  if (props.view.hasPending) {
    return props.showStatus ? "Optimizing additional audio formats…" : null;
  }
  return null;
});

const rootClassName = computed(() => "media-audio");

function handleError(): void {
  interaction.value = { signature: sourceSignature.value, errored: true };
}
</script>

<template>
  <div :class="rootClassName">
    <audio
      v-if="hasSources"
      :key="sourceSignature"
      controls
      preload="metadata"
      :aria-label="props.label ?? undefined"
      @error="handleError"
    >
      <source
        v-for="source in props.view.sources"
        :key="`${source.variant}:${source.file}`"
        :src="source.url"
        :type="source.type"
      />
    </audio>
    <p v-if="message" class="media-status" role="status">{{ message }}</p>
  </div>
</template>
