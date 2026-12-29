<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import ActionMessage, { type ActionState } from "@/components/ui/ActionMessage.vue";
import { mapSpeechError, saveSpeechSettings } from "../api";
import { groupSpeechSettings, settingStep } from "../settings-groups";
import type { SpeechSettings } from "../types";

const props = defineProps<{ settings: SpeechSettings }>();
const emit = defineEmits<{ saved: [] }>();

const groups = computed(() => groupSpeechSettings(props.settings.definitions));
const values = reactive<Record<string, string>>({});
const pending = ref(false);
const state = ref<ActionState | null>(null);

function resetValues(): void {
  for (const definition of props.settings.definitions) {
    const effective = props.settings.settings[definition.key] ?? definition.default;
    values[definition.key] = String(effective);
  }
}

watch(() => props.settings, resetValues, { immediate: true, deep: true });

async function save(): Promise<void> {
  if (pending.value) return;
  const patch: Record<string, number> = {};
  for (const definition of props.settings.definitions) {
    const raw = String(values[definition.key] ?? "").trim();
    const value = Number(raw);
    if (raw === "" || !Number.isFinite(value)) {
      state.value = { success: false, error: "Every setting needs a finite number." };
      return;
    }
    patch[definition.key] = value;
  }
  if (Object.keys(patch).length === 0) {
    state.value = { success: false, error: "No settings were submitted." };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    await saveSpeechSettings(patch);
    state.value = { success: true };
    emit("saved");
  } catch (error) {
    state.value = { success: false, error: mapSpeechError(error, "settings") };
  } finally {
    pending.value = false;
  }
}

function onSubmit(): void {
  void save();
}
</script>

<template>
  <form @submit.prevent="onSubmit">
    <p class="form-note">
      Changes apply to new sessions; existing sessions keep their current profile and behavior.
    </p>
    <fieldset v-for="group in groups" :key="group.title" class="settings-group">
      <legend>{{ group.title }}</legend>
      <div class="settings-grid">
        <div v-for="definition in group.definitions" :key="definition.key" class="setting-field">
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
            :step="settingStep(definition)"
          />
          <p class="setting-hint">
            <code>{{ definition.key }}</code> &middot; {{ definition.min }}–{{ definition.max }}
            &middot; default {{ definition.default }}
          </p>
        </div>
      </div>
    </fieldset>
    <button type="submit" class="btn btn-primary" :disabled="pending">
      {{ pending ? "Saving..." : "Save settings" }}
    </button>
    <ActionMessage :state="state" success-text="Saved. New sessions use these values." />
  </form>
</template>

<style scoped>
.form-note {
  color: var(--color-muted);
  font-size: 0.8rem;
  margin-bottom: 0.75rem;
}

.settings-group {
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  padding: 0.75rem;
  margin-bottom: 0.75rem;
}

.settings-group legend {
  font-size: 0.85rem;
  font-weight: 600;
  padding: 0 0.25rem;
}

.settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
  gap: 0.75rem;
}

.setting-field {
  min-width: 0;
}

.setting-field label {
  display: block;
  font-size: 0.8rem;
}

.setting-field input {
  width: 100%;
  box-sizing: border-box;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.85rem;
}

.setting-hint {
  color: var(--color-muted);
  font-size: 0.7rem;
  margin: 0.2rem 0 0;
}
</style>
