<script setup lang="ts">
import { ref } from "vue";
import { deleteLibraryItem } from "../api";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{ mediaId: string }>();
const emit = defineEmits<{ changed: [] }>();

const pending = ref(false);
const error = ref<string | null>(null);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  if (
    !window.confirm(
      "Delete this library item? The library reference is removed; the media asset remains until retention cleanup.",
    )
  ) {
    return;
  }
  pending.value = true;
  error.value = null;
  try {
    await deleteLibraryItem(props.mediaId);
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to delete the library item.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <input type="hidden" name="mediaId" :value="props.mediaId" />
    <button type="submit" class="btn btn-outline" :disabled="pending">
      {{ pending ? "Deleting…" : "Delete" }}
    </button>
    <p v-if="error" class="media-delete-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.media-delete-error {
  font-size: 0.8rem;
  color: #c0392b;
  margin-top: 0.35rem;
}
</style>
