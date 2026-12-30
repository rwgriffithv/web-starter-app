<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { mapSpeechError, setActiveSpeechProfile } from "../api";
import type { ActiveInterruptProfile, SpeechPhraseProfile } from "../types";

const props = defineProps<{
  active: ActiveInterruptProfile;
  profiles: SpeechPhraseProfile[];
}>();
const emit = defineEmits<{ saved: [] }>();

const selected = ref(props.active.id ?? "");
const pending = ref(false);
const state = ref<ActionState | null>(null);

const currentIsKnown = computed(
  () =>
    props.active.id !== null && props.profiles.some((profile) => profile.id === props.active.id),
);

async function save(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    const id = selected.value.trim();
    await setActiveSpeechProfile(id === "" ? null : id);
    state.value = { success: true };
    emit("saved");
  } catch (error) {
    state.value = { success: false, error: mapSpeechError(error, "active") };
  } finally {
    pending.value = false;
  }
}

function onSubmit(): void {
  void save();
}
</script>

<template>
  <form
    :key="`${props.active.raw ?? 'none'}:${props.profiles.map((profile) => `${profile.id}:${profile.enabled}:${profile.label}`).join('|')}`"
    @submit.prevent="onSubmit"
  >
    <div class="form-field">
      <label for="active-profile">Active interrupt profile</label>
      <select id="active-profile" v-model="selected" name="profile_id">
        <option value="">None (disable interrupt)</option>
        <option v-if="props.active.id !== null && !currentIsKnown" :value="props.active.id">
          Current: {{ props.active.id }} (missing)
        </option>
        <option v-for="profile in props.profiles" :key="profile.id" :value="profile.id">
          {{ profile.label }} ({{ profile.id }}){{ profile.enabled ? "" : " — disabled" }}
        </option>
      </select>
      <p class="form-hint">
        New sessions use this profile for interrupt only. Phrase-detection profiles are requested
        per feature/page through the capability endpoint and are not globally selected. Existing
        sessions keep the profile they started with. Selecting None disables interrupt for new
        sessions and prevents a future seed from re-enabling it.
      </p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save active profile" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving active profile..."
      success-text="Active interrupt profile saved. New sessions use it for interrupt."
    />
  </form>
</template>
