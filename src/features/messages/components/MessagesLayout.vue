<script setup lang="ts">
import type { ModerationStatus } from "../types";
import ModerationBanner from "./ModerationBanner.vue";

defineProps<{ moderationStatus: ModerationStatus | null }>();
const emit = defineEmits<{ updated: [] }>();
</script>

<template>
  <div
    v-if="
      moderationStatus !== null &&
      (moderationStatus.activeBan !== null || moderationStatus.warnings.length > 0)
    "
    class="moderation-banner-wrap"
  >
    <div class="container message-container">
      <ModerationBanner
        :active-ban="moderationStatus.activeBan"
        :warnings="moderationStatus.warnings"
        @updated="emit('updated')"
      />
    </div>
  </div>
  <slot />
</template>
