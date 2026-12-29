<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { saveDisplayName } from "../api";
import { displayError } from "../errors";

const props = defineProps<{ currentName: string }>();
const emit = defineEmits<{ saved: [name: string] }>();

const pending = ref(false);
const error = ref<string | null>(null);
const saved = ref(false);
const name = ref(props.currentName);

watch(
  () => props.currentName,
  (next) => {
    if (!pending.value) name.value = next;
  },
);

const statusText = computed(() => {
  if (pending.value) return "Saving display name...";
  if (error.value !== null) return error.value;
  return saved.value ? "Display name saved." : "";
});

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  saved.value = false;
  try {
    const result = await saveDisplayName(name.value);
    if (result.error) {
      error.value = result.error;
      return;
    }
    if (result.name !== undefined) name.value = result.name;
    saved.value = true;
    emit("saved", result.name ?? name.value);
  } catch (caught) {
    error.value = displayError(caught);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="handleSubmit">
    <div class="form-group">
      <label for="display-name">Display name</label>
      <input
        id="display-name"
        v-model="name"
        name="name"
        type="text"
        aria-describedby="display-name-help"
      />
      <p id="display-name-help" class="message-help">
        1–128 bytes (UTF-8); non-Latin text uses extra bytes.
      </p>
    </div>
    <button type="submit" class="btn btn-primary" :disabled="pending">
      {{ pending ? "Saving..." : "Save display name" }}
    </button>
    <p class="message-status" aria-live="polite">{{ statusText }}</p>
  </form>
</template>
