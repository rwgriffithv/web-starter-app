<script setup lang="ts">
import { ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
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
const validationError = ref<string | null>(null);
const state = ref<ActionState | null>(null);

watch(
  () => props.mediaSettings,
  (next) => {
    values.value = buildValues(next);
  },
);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  state.value = null;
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
    validationError.value = `Invalid value for: ${invalid.join(", ")}.`;
    return;
  }
  if (Object.keys(patch).length === 0) {
    validationError.value = "No settings provided.";
    return;
  }
  validationError.value = null;
  pending.value = true;
  try {
    await saveMediaSettings(patch);
    state.value = { success: true };
    emit("changed");
  } catch (caught) {
    state.value = {
      success: false,
      error: mediaActionErrorText(caught, "Failed to update media settings."),
    };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form @submit.prevent="handleSubmit">
    <div class="form-grid">
      <div
        v-for="definition in props.mediaSettings.definitions"
        :key="definition.key"
        class="form-field"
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
        <p class="form-hint">
          <code>{{ definition.key }}</code> · {{ definition.min }}–{{ definition.max }} · default
          {{ definition.default }}
        </p>
      </div>
    </div>
    <p v-if="validationError" class="form-error" role="alert">{{ validationError }}</p>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save settings" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving media settings..."
      success-text="Media settings saved."
    />
  </form>
</template>
