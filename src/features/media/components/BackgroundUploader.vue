<script setup lang="ts">
import type {
  MediaPickerBrowseResult,
  MediaPickerTagPage,
  MediaPickerTarget,
} from "@/lib/media-admin-types";
import MediaPicker from "./MediaPicker.vue";

const props = withDefaults(
  defineProps<{
    target: MediaPickerTarget;
    accept: string;
    uploadTimeoutMs: number;
    initialBrowse?: MediaPickerBrowseResult | null;
    initialBrowseUnavailable?: boolean;
    initialTags?: MediaPickerTagPage | null;
    initialTagsUnavailable?: boolean;
  }>(),
  {
    initialBrowse: null,
    initialBrowseUnavailable: false,
    initialTags: null,
    initialTagsUnavailable: false,
  },
);

const emit = defineEmits<{ changed: [] }>();
</script>

<template>
  <MediaPicker
    :target="props.target"
    :accept="props.accept"
    :upload-timeout-ms="props.uploadTimeoutMs"
    :initial-browse="props.initialBrowse"
    :initial-browse-unavailable="props.initialBrowseUnavailable"
    :initial-tags="props.initialTags"
    :initial-tags-unavailable="props.initialTagsUnavailable"
    @changed="emit('changed')"
  />
</template>
