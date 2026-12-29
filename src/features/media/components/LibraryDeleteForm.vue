<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { deleteLibraryItem } from "../api";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{ mediaId: string }>();
const emit = defineEmits<{ changed: [] }>();

const pending = ref(false);
const state = ref<ActionState | null>(null);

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
  state.value = null;
  try {
    await deleteLibraryItem(props.mediaId);
    emit("changed");
  } catch (caught) {
    state.value = {
      success: false,
      error: mediaActionErrorText(caught, "Failed to delete the library item."),
    };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <input type="hidden" name="mediaId" :value="props.mediaId" />
    <div class="form-actions">
      <button type="submit" class="btn btn-outline" :disabled="pending">
        {{ pending ? "Deleting..." : "Delete" }}
      </button>
    </div>
    <ActionMessage :state="state" :pending="pending" pending-text="Deleting library item..." />
  </form>
</template>
