<script setup lang="ts">
import { ref } from "vue";
import type { MediaTagView } from "@/lib/media-admin-types";

const props = defineProps<{
  tag: MediaTagView;
  pending: boolean;
}>();

const emit = defineEmits<{
  rename: [tagId: string, name: string];
  delete: [tag: MediaTagView];
}>();

const name = ref(props.tag.name);

function countLabel(count: number): string {
  return `${count} namespace-wide reference${count === 1 ? "" : "s"}`;
}
</script>

<template>
  <li class="media-tag-row">
    <form class="media-tag-rename" @submit.prevent="emit('rename', props.tag.id, name)">
      <label class="media-visually-hidden" :for="`tag-name-${props.tag.id}`">
        Rename tag {{ props.tag.name }}
      </label>
      <input
        :id="`tag-name-${props.tag.id}`"
        v-model="name"
        type="text"
        :disabled="props.pending"
        :aria-label="`Rename tag ${props.tag.name}`"
      />
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="props.pending || name === props.tag.name"
        :aria-label="`Save rename for ${props.tag.name}`"
      >
        Rename
      </button>
    </form>
    <span class="media-tag-count">{{ countLabel(props.tag.referenceCount) }}</span>
    <button
      type="button"
      class="btn btn-outline btn-sm"
      :disabled="props.pending"
      :aria-label="`Delete tag ${props.tag.name}`"
      @click="emit('delete', props.tag)"
    >
      Delete
    </button>
  </li>
</template>
