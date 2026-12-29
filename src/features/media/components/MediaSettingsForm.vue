<script setup lang="ts">
import { ref, watch } from "vue";
import type { MediaSettings } from "../types";
import { saveMediaSettings } from "../api";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{ mediaSettings: MediaSettings }>();
const emit = defineEmits<{ changed: [] }>();

function buildValues(settings: MediaSettings): Record<string, string> {
  const values: Record<string, string> = {};
  for (const definition of settings.definitions) {
    values[definition.key] = String(settings.settings[definition.key] ?? definition.default);
  }
  return values;
}

const values = ref<Record<string, string>>(buildValues(props.mediaSettings));
const pending = ref(false);
const error = ref<string | null>(null);

watch(
  () => props.mediaSettings,
  (next) => {
    values.value = buildValues(next);
  },
);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  const patch: Record<string, number> = {};
  const invalid: string[] = [];
  for (const definition of props.mediaSettings.definitions) {
    const raw = (values.value[definition.key] ?? "").trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed)) {
      invalid.push(definition.key);
      continue;
    }
    patch[definition.key] = parsed;
  }
  if (invalid.length > 0) {
    error.value = `Invalid value for: ${invalid.join(", ")}.`;
    return;
  }
  if (Object.keys(patch).length === 0) {
    error.value = "No settings provided.";
    return;
  }
  pending.value = true;
  error.value = null;
  try {
    await saveMediaSettings(patch);
    emit("changed");
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to update media settings.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <div class="media-settings-grid">
      <div
        v-for="definition in props.mediaSettings.definitions"
        :key="definition.key"
        class="media-setting-field"
      >
        <label :for="`setting_${definition.key}`">
          {{ definition.label }}{{ definition.unit ? ` (${definition.unit})` : "" }}
        </label>
        <input
          :id="`setting_${definition.key}`"
          v-model="values[definition.key]"
          :name="`setting_${definition.key}`"
          type="number"
          :min="definition.min"
          :max="definition.max"
          :disabled="pending"
        />
      </div>
    </div>
    <button type="submit" class="btn btn-primary media-settings-submit" :disabled="pending">
      {{ pending ? "Saving…" : "Save" }}
    </button>
    <p v-if="error" class="media-form-error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.media-settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
  gap: 0.75rem;
}
.media-setting-field {
  min-width: 0;
}
.media-setting-field label {
  display: block;
  font-size: 0.8rem;
  margin-bottom: 0.25rem;
}
.media-setting-field input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.85rem;
}
.media-settings-submit {
  margin-top: 0.75rem;
}
.media-form-error {
  font-size: 0.8rem;
  color: #c0392b;
  margin-top: 0.5rem;
}
</style>
