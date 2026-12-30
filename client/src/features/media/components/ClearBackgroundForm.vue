<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { clearBackgroundTarget } from "../api";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{
  target: "home" | "admin";
  label: string;
}>();

const emit = defineEmits<{ changed: [] }>();
const pending = ref(false);
const state = ref<ActionState | null>(null);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  if (!window.confirm("Remove this background? The media reference is deleted immediately.")) {
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    await clearBackgroundTarget(props.target);
    emit("changed");
  } catch (caught) {
    state.value = {
      success: false,
      error: mediaActionErrorText(caught, "Failed to remove the background."),
    };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <input type="hidden" name="target" :value="props.target" />
    <div class="form-actions">
      <button type="submit" class="btn btn-outline" :disabled="pending">
        {{ pending ? "Removing..." : props.label }}
      </button>
    </div>
    <ActionMessage :state="state" :pending="pending" pending-text="Removing background..." />
  </form>
</template>
