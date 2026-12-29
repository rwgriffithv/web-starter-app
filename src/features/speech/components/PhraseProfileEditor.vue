<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { truncateCodePoints } from "@/lib/speech-format";
import { deleteSpeechProfile, isSpeechProfileId, mapSpeechError, saveSpeechProfile } from "../api";
import type { SpeechPhraseProfile } from "../types";

const MAX_PHRASES = 32;
const MAX_PHRASE_CHARS = 64;
const SUGGESTED_PHRASES = [
  "stop",
  "cancel",
  "stop the music",
  "never mind",
  "that's enough",
] as const;

const props = withDefaults(
  defineProps<{
    profile?: SpeechPhraseProfile | null;
    activeId?: string | null;
  }>(),
  { profile: null, activeId: null },
);
const emit = defineEmits<{ saved: []; deleted: [] }>();

const isNew = computed(() => props.profile === null);
const profileKey = computed(() => props.profile?.id ?? "new");

const id = ref(props.profile?.id ?? "");
const label = ref(props.profile?.label ?? "");
const enabled = ref(props.profile?.enabled ?? true);
const rows = ref<string[]>(
  props.profile && props.profile.phrases.length > 0 ? [...props.profile.phrases] : [""],
);
const revision = ref(0);
const pending = ref(false);
const state = ref<ActionState | null>(null);

function normalizePhrase(value: string): string {
  return value.trim().replace(/-/g, " ").replace(/\s+/g, " ").toLowerCase();
}

function codePointLength(value: string): number {
  return [...value].length;
}

const nonEmpty = computed(() => rows.value.filter((row) => row.trim().length > 0));
const normalizedRows = computed(() => nonEmpty.value.map(normalizePhrase));
const duplicates = computed(() => {
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const value of normalizedRows.value) {
    if (seen.has(value)) duplicate.add(value);
    seen.add(value);
  }
  return duplicate;
});
const suggestionSet = computed(() => new Set(normalizedRows.value));
const active = computed(() => props.profile !== null && props.activeId === props.profile.id);

function updateRow(index: number, value: string): void {
  rows.value = rows.value.map((row, rowIndex) =>
    rowIndex === index ? truncateCodePoints(value, MAX_PHRASE_CHARS) : row,
  );
}

function onPhraseInput(index: number, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) updateRow(index, target.value);
}

function addRow(): void {
  if (rows.value.length >= MAX_PHRASES) return;
  rows.value = [...rows.value, ""];
}

function removeRow(index: number): void {
  if (rows.value.length <= 1) {
    rows.value = [""];
    return;
  }
  rows.value = rows.value.filter((_, rowIndex) => rowIndex !== index);
}

function moveRow(index: number, direction: -1 | 1): void {
  const target = index + direction;
  if (target < 0 || target >= rows.value.length) return;
  const next = [...rows.value];
  const from = next[index];
  const to = next[target];
  if (from === undefined || to === undefined) return;
  next[index] = to;
  next[target] = from;
  rows.value = next;
}

function addSuggestion(phrase: string): void {
  const values = rows.value.filter((row) => row.trim().length > 0);
  if (values.length >= MAX_PHRASES) return;
  if (values.some((row) => normalizePhrase(row) === normalizePhrase(phrase))) return;
  rows.value = [...rows.value, phrase];
}

function resetNewEditor(): void {
  id.value = "";
  label.value = "";
  enabled.value = true;
  rows.value = [""];
  revision.value += 1;
}

async function save(): Promise<void> {
  if (pending.value) return;
  const profileId = id.value.trim();
  if (!isSpeechProfileId(profileId)) {
    state.value = {
      success: false,
      error:
        "Profile ID must start with a lowercase letter and contain only lowercase letters, digits, hyphens, or underscores (32 max).",
    };
    return;
  }
  const profileLabel = label.value.trim();
  if (profileLabel.length === 0 || profileLabel.length > 64) {
    state.value = { success: false, error: "Label must be 1-64 characters." };
    return;
  }
  const phrases = rows.value.map((phrase) => phrase.trim()).filter((phrase) => phrase.length > 0);
  if (enabled.value && phrases.length === 0) {
    state.value = { success: false, error: "Enabled profiles need at least one phrase." };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    await saveSpeechProfile(profileId, {
      label: profileLabel,
      enabled: enabled.value,
      phrases,
    });
    state.value = { success: true };
    if (isNew.value) resetNewEditor();
    emit("saved");
  } catch (error) {
    state.value = { success: false, error: mapSpeechError(error, "profile") };
  } finally {
    pending.value = false;
  }
}

async function remove(): Promise<void> {
  if (props.profile === null || pending.value) return;
  if (!window.confirm(`Delete profile "${props.profile.id}"?`)) return;
  pending.value = true;
  state.value = null;
  try {
    await deleteSpeechProfile(props.profile.id);
    state.value = { success: true };
    emit("deleted");
  } catch (error) {
    state.value = {
      success: false,
      error: mapSpeechError(error, "delete"),
    };
  } finally {
    pending.value = false;
  }
}

function onSave(): void {
  void save();
}

function onDelete(): void {
  void remove();
}
</script>

<template>
  <div class="phrase-profile-editor" :data-profile-id="profileKey">
    <p v-if="active" class="active-badge">Active for new sessions</p>
    <form :key="`${profileKey}:${revision}`" @submit.prevent="onSave">
      <input type="hidden" name="intent" value="save" />
      <div class="form-stack">
        <div class="form-field">
          <label :for="`profile-id-${profileKey}`">ID</label>
          <input
            :id="`profile-id-${profileKey}`"
            v-model="id"
            name="id"
            :readonly="!isNew"
            pattern="[a-z][a-z0-9_-]{0,31}"
            required
          />
          <p class="form-hint">
            Lowercase letters, digits, hyphens, or underscores; must start with a letter.
          </p>
        </div>
        <div class="form-field">
          <label :for="`profile-label-${profileKey}`">Label</label>
          <input
            :id="`profile-label-${profileKey}`"
            v-model="label"
            name="label"
            maxlength="64"
            required
          />
        </div>
        <label class="form-check">
          <input v-model="enabled" type="checkbox" name="enabled" />
          Enabled
        </label>

        <fieldset class="phrases-fieldset">
          <legend>Phrases ({{ nonEmpty.length }}/{{ MAX_PHRASES }})</legend>
          <p class="form-hint">
            One full phrase per row, including multi-word phrases. Detection is OR over the list;
            the first configured match wins, so put longer or more specific phrases first.
          </p>
          <div
            v-for="(row, index) in rows"
            :key="`${profileKey}:${revision}:${index}`"
            class="phrase-row"
          >
            <input
              :id="`profile-phrase-${profileKey}-${index}`"
              :value="row"
              :aria-label="`Phrase ${index + 1}`"
              name="phrases"
              class="phrase-input"
              @input="onPhraseInput(index, $event)"
            />
            <span
              :aria-label="`Phrase ${index + 1} character count`"
              class="phrase-count"
              :class="{ limit: codePointLength(row) >= MAX_PHRASE_CHARS }"
            >
              {{ codePointLength(row) }}/{{ MAX_PHRASE_CHARS }}
            </span>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === 0"
              :aria-label="`Move phrase ${index + 1} up`"
              @click="moveRow(index, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="index === rows.length - 1"
              :aria-label="`Move phrase ${index + 1} down`"
              @click="moveRow(index, 1)"
            >
              ↓
            </button>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              :aria-label="`Remove phrase ${index + 1}`"
              @click="removeRow(index)"
            >
              Remove
            </button>
          </div>
          <button
            type="button"
            class="btn btn-outline btn-sm"
            :disabled="rows.length >= MAX_PHRASES"
            @click="addRow"
          >
            Add phrase
          </button>
          <p v-if="duplicates.size > 0" class="duplicate-warning">
            Duplicate or equivalent phrases are present; the service rejects them. Duplicates are
            compared after trimming, lowercasing, and normalizing hyphens.
          </p>
        </fieldset>

        <details>
          <summary>Suggested phrases</summary>
          <p class="form-hint">
            Suggestions only; nothing is added automatically. A phrase is appended once when it is
            not already present.
          </p>
          <div class="suggestion-row">
            <button
              v-for="suggestion in SUGGESTED_PHRASES"
              :key="suggestion"
              type="button"
              class="btn btn-outline btn-sm"
              :disabled="
                nonEmpty.length >= MAX_PHRASES || suggestionSet.has(normalizePhrase(suggestion))
              "
              :aria-label="`Add suggested phrase &quot;${suggestion}&quot;`"
              @click="addSuggestion(suggestion)"
            >
              {{ suggestion }}
            </button>
          </div>
        </details>

        <p class="form-hint">
          Up to 32 phrases, 64 characters each, using letters, digits, spaces, and apostrophes.
          Hyphens normalize to spaces; multi-word phrases match as a consecutive whole-word
          sequence. The service owns the full grammar and rejects invalid content. Disabled profiles
          may be saved with no phrases; enabling requires at least one.
        </p>
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" :disabled="pending">
          {{ pending ? "Saving..." : "Save profile" }}
        </button>
      </div>
      <ActionMessage
        :state="state"
        :pending="pending"
        pending-text="Saving profile..."
        success-text="Profile saved."
      />
    </form>

    <form v-if="props.profile !== null" class="delete-form" @submit.prevent="onDelete">
      <div class="form-actions">
        <button type="submit" class="btn btn-outline" :disabled="pending">
          {{ pending ? "Deleting profile..." : "Delete profile" }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.phrase-profile-editor {
  margin-bottom: var(--space-4);
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
}

.active-badge {
  display: inline-block;
  margin: 0 0 var(--space-2);
  padding: 0.1rem 0.45rem;
  border-radius: var(--radius-sm);
  background: var(--color-success-soft);
  color: var(--color-success);
  font-size: var(--text-xs);
  font-weight: 600;
}

.phrases-fieldset {
  border: none;
  margin: 0;
  padding: 0;
}

.phrases-fieldset legend {
  padding: 0;
  margin-bottom: var(--space-1);
  font-size: var(--text-sm);
  font-weight: 600;
}

.phrase-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
  margin-bottom: var(--space-2);
}

.phrase-input {
  flex: 1 1 12rem;
  min-width: 0;
  width: auto;
}

.phrase-count {
  min-width: 2.6rem;
  text-align: right;
  font-size: var(--text-xs);
  color: var(--color-muted);
}

.phrase-count.limit {
  color: var(--color-error);
}

.duplicate-warning {
  margin: var(--space-1) 0 0;
  color: var(--color-warning);
  font-size: var(--text-xs);
  line-height: 1.5;
}

summary {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  cursor: pointer;
}

.suggestion-row {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
  margin-top: var(--space-2);
}

.delete-form {
  margin-top: var(--space-3);
}
</style>
