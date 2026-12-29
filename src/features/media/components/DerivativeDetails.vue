<script setup lang="ts">
import type { MediaManifest } from "@/lib/media-manifest";
import type { MediaDeliveryView } from "@/lib/media-delivery";

const props = defineProps<{
  manifest: MediaManifest;
  view: MediaDeliveryView | null;
}>();

function formatDuration(durationMs: number | null): string {
  if (durationMs === null) return "—";
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function formatSize(size: number | null): string {
  if (size === null) return "not materialized";
  return `${size} bytes`;
}
</script>

<template>
  <div v-if="props.view" class="media-derivative-details">
    <template v-if="props.view.kind === 'image' && props.manifest.image">
      <h3>Image plan</h3>
      <ul>
        <li v-for="format in props.manifest.image.formats" :key="format.format">
          {{ format.format }} ({{ format.mime }}):
          {{
            format.files
              .map((file) => `${file.width}×${file.height} ${formatSize(file.size)}`)
              .join(", ")
          }}
        </li>
      </ul>
    </template>
    <template v-else-if="props.view.kind === 'video'">
      <h3>Video derivatives</h3>
      <ul>
        <li v-for="entry in props.view.entries" :key="entry.variant">
          {{ entry.variant }} ({{ entry.mime }}) · {{ entry.status }} ·
          {{
            entry.width !== null && entry.height !== null
              ? `${entry.width}×${entry.height}`
              : "dimensions pending"
          }}
          · {{ formatDuration(entry.durationMs) }} · {{ formatSize(entry.size) }}
          {{ entry.audioCodec ? ` · audio ${entry.audioCodec}` : " · no audio" }}
        </li>
      </ul>
    </template>
    <template v-else-if="props.view.kind === 'audio'">
      <h3>Audio derivatives</h3>
      <ul>
        <li v-for="entry in props.view.entries" :key="entry.variant">
          {{ entry.variant }} ({{ entry.mime }}) · {{ entry.status }} ·
          {{ formatDuration(entry.durationMs) }} · {{ formatSize(entry.size) }}
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.media-derivative-details {
  margin-top: 1.5rem;
  font-size: 0.85rem;
}
.media-derivative-details h3 {
  font-size: 0.9rem;
  font-weight: 600;
  margin-bottom: 0.4rem;
}
</style>
