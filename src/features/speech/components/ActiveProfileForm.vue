<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage, { type ActionState } from "@/components/ui/ActionMessage.vue";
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
    <div class="active-profile-row">
      <div class="field">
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
      </div>
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save active profile" }}
      </button>
    </div>
    <p class="field-note">
      New sessions use this profile for interrupt only. Phrase-detection profiles are requested per
      feature/page through the capability endpoint and are not globally selected. Existing sessions
      keep the profile they started with. Selecting None disables interrupt for new sessions and
      prevents a future seed from re-enabling it.
    </p>
    <ActionMessage
      :state="state"
      success-text="Active interrupt profile saved. New sessions use it for interrupt."
    />
  </form>
</template>

<style scoped>
.active-profile-row {
  display: flex;
  gap: 0.5rem;
  align-items: end;
  flex-wrap: wrap;
}

.field {
  flex: 1 1 18rem;
  min-width: 0;
}

.field label {
  display: block;
  font-size: 0.8rem;
  margin-bottom: 0.2rem;
}

.field select {
  width: 100%;
  box-sizing: border-box;
  padding: 0.4rem 0.6rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.85rem;
}

.field-note {
  color: var(--color-muted);
  font-size: 0.75rem;
  margin: 0.35rem 0 0;
}
</style>
