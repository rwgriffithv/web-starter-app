<script setup lang="ts">
import { ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { saveAdminMessageSettings } from "../admin-api";
import {
  UNRECOGNIZED_MESSAGE,
  buildSettingsFormFields,
  validateMessageSettingsFields,
  type MessageSettings,
} from "../admin-types";

const props = defineProps<{ settings: MessageSettings }>();
const emit = defineEmits<{ saved: [] }>();

const values = ref<Record<string, string>>(buildSettingsFormFields(props.settings));
const state = ref<ActionState | null>(null);
const pending = ref(false);

watch(
  () => JSON.stringify(props.settings.settings),
  () => {
    values.value = buildSettingsFormFields(props.settings);
  },
);

function onInput(key: string, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    values.value[`setting_${key}`] = target.value;
  }
}

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  const fields = { ...values.value };
  const validation = validateMessageSettingsFields(fields, props.settings.definitions);
  if (!validation.ok) {
    state.value = { success: false, error: validation.error };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const result = await saveAdminMessageSettings(fields);
    state.value = result;
    if (result.success) emit("saved");
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-settings-form" noValidate @submit.prevent="onSubmit">
    <div class="form-grid">
      <div v-for="definition in settings.definitions" :key="definition.key" class="form-field">
        <label :for="`setting_${definition.key}`">
          {{ definition.label }}{{ definition.unit ? ` (${definition.unit})` : "" }}
        </label>
        <input
          :id="`setting_${definition.key}`"
          :name="`setting_${definition.key}`"
          type="number"
          :min="definition.min"
          :max="definition.max"
          step="1"
          :value="values[`setting_${definition.key}`] ?? ''"
          @input="onInput(definition.key, $event)"
        />
        <p class="form-hint">
          <code>{{ definition.key }}</code> · {{ definition.min }}–{{ definition.max }} · default
          {{ definition.default }}
        </p>
      </div>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save settings" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving message settings..."
      success-text="Message settings saved."
    />
  </form>
</template>
