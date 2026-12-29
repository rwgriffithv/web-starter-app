<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  mediaFileUrlBuilder,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import type { MediaDeliveryView } from "@/lib/media-delivery";
import type { MediaTagView } from "@/lib/media-admin-types";
import type { MediaLibraryCardView } from "../types";
import { useMediaDerivativePoll } from "../composables/useMediaDerivativePoll";
import LibraryDeleteForm from "./LibraryDeleteForm.vue";
import MediaAudio from "./MediaAudio.vue";
import MediaPicture from "./MediaPicture.vue";
import MediaTagAssignment from "./MediaTagAssignment.vue";
import MediaVideo from "./MediaVideo.vue";

const props = withDefaults(
  defineProps<{
    cards: MediaLibraryCardView[];
    sizes: string;
    urlScope: MediaUrlScope | null;
    initialTags?: MediaTagView[];
    initialTagTotal?: number;
    initialTagLimit?: number;
  }>(),
  {
    initialTags: () => [],
    initialTagTotal: 0,
  },
);

const emit = defineEmits<{ changed: [] }>();

const polled = ref<MediaLibraryCardView[] | null>(null);
const liveCards = computed(() => polled.value ?? props.cards);

watch(
  () => props.cards,
  () => {
    polled.value = null;
  },
);

const pendingAssetIds = computed(() =>
  liveCards.value.flatMap((card) => {
    const view = card.view;
    return view && (view.kind === "video" || view.kind === "audio") && view.hasPending
      ? [card.mediaId]
      : [];
  }),
);

useMediaDerivativePoll({
  pending: () => props.urlScope !== null && pendingAssetIds.value.length > 0,
  assetIds: () => pendingAssetIds.value,
  source: "admin",
  onManifests: (manifests) => {
    const scope = props.urlScope;
    if (!scope) return;
    const byId = new Map(manifests.map((manifest) => [manifest.assetId, manifest]));
    const currentCards = liveCards.value;
    let changed = false;
    const nextCards = currentCards.map((card) => {
      const manifest = byId.get(card.mediaId);
      if (!manifest || !card.view) return card;
      if (manifest.kind !== "video" && manifest.kind !== "audio") return card;
      const view = buildMediaDelivery(manifest, {
        fileUrl: mediaFileUrlBuilder(scope, manifest.assetId),
        sizes: props.sizes,
        alt: card.originalName,
      });
      if (view.kind !== "video" && view.kind !== "audio") return card;
      changed = true;
      return { ...card, badge: mediaDerivativeBadge(view), view: view as MediaDeliveryView };
    });
    if (changed) polled.value = nextCards;
  },
});

function visibilityLabel(visibility: MediaLibraryCardView["visibility"]): string {
  return visibility === "public" ? "Public" : "Private";
}
</script>

<template>
  <div class="media-library-grid">
    <div v-for="card in liveCards" :key="card.key" class="media-library-card">
      <div class="media-library-preview">
        <MediaPicture
          v-if="card.view?.kind === 'image' && card.view.picture"
          :picture="card.view.picture"
          :alt="card.originalName"
          loading="lazy"
          decoding="async"
          class="media-library-picture"
        />
        <MediaVideo
          v-else-if="card.view?.kind === 'video'"
          :view="card.view"
          variant="player"
          :label="card.originalName"
          :show-status="false"
        />
        <MediaAudio
          v-else-if="card.view?.kind === 'audio'"
          :view="card.view"
          :label="card.originalName"
          :show-status="false"
        />
        <a v-else-if="card.view?.kind === 'document'" :href="card.view.url">
          Download {{ card.view.originalName }}
        </a>
        <span v-else class="media-library-unavailable">Media unavailable</span>
      </div>
      <div class="media-library-title-row">
        <RouterLink :to="`/admin/media/asset/${card.mediaId}`" class="media-library-link">
          {{ card.originalName }}
        </RouterLink>
        <span v-if="card.badge" class="badge">{{ card.badge }}</span>
        <span class="media-visibility-label">{{ visibilityLabel(card.visibility) }}</span>
      </div>
      <div class="media-library-kind">{{ card.kindLabel }}</div>
      <MediaTagAssignment
        :media-id="card.mediaId"
        :label="card.originalName"
        :assigned-tags="card.tags"
        :initial-tags="props.initialTags"
        :initial-total="props.initialTagTotal"
        :initial-limit="props.initialTagLimit"
        @changed="emit('changed')"
      />
      <LibraryDeleteForm :media-id="card.mediaId" @changed="emit('changed')" />
    </div>
  </div>
</template>

<style scoped>
.media-library-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  flex-wrap: wrap;
}
.media-library-link {
  font-size: var(--text-sm);
  font-weight: 600;
  color: inherit;
}
.media-library-kind {
  font-size: var(--text-xs);
  color: var(--color-muted);
}
.media-library-unavailable {
  font-size: var(--text-xs);
  color: var(--color-muted);
}
</style>
