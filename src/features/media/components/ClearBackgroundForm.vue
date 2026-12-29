<script setup lang="ts">
import { ref } from "vue";
import { clearBackgroundTarget } from "../api";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{
  target: "home" | "admin";
  label: string;
}>();

const emit = defineEmits<{ changed: [] }>();
const pending = ref(false);
const error = ref<string | null>(null);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  if (!window.confirm("Remove this background? The media reference is deleted immediately.")) {
    return;
  }
  pending.value = true;
  error.value = null;
  try {
    await clearBackgroundTarget(props.target);
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to remove the background.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <input type="hidden" name="target" :value="props.target" />
    <button type="submit" class="btn btn-outline" :disabled="pending">
      {{ props.label }}
    </button>
    <p v-if="error" class="media-form-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.media-form-error {
  font-size: 0.8rem;
  color: #c0392b;
  margin-top: 0.5rem;
}
</style>
