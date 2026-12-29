<script setup lang="ts">
import { ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { saveDisplayName } from "../api";
import { displayError } from "../errors";

const props = defineProps<{ currentName: string }>();
const emit = defineEmits<{ saved: [name: string] }>();

const pending = ref(false);
const state = ref<ActionState | null>(null);
const name = ref(props.currentName);

watch(
  () => props.currentName,
  (next) => {
    if (!pending.value) name.value = next;
  },
);

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    const result = await saveDisplayName(name.value);
    if (result.error) {
      state.value = { success: false, error: result.error };
      return;
    }
    if (result.name !== undefined) name.value = result.name;
    state.value = { success: true };
    emit("saved", result.name ?? name.value);
  } catch (caught) {
    state.value = { success: false, error: displayError(caught) };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="handleSubmit">
    <div class="form-field">
      <label for="display-name">Display name</label>
      <input
        id="display-name"
        v-model="name"
        name="name"
        type="text"
        aria-describedby="display-name-help"
      />
      <p id="display-name-help" class="form-hint">
        1–128 bytes (UTF-8); non-Latin text uses extra bytes.
      </p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save display name" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving display name..."
      success-text="Display name saved."
    />
  </form>
</template>
