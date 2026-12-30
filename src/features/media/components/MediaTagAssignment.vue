<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import type { MediaReferenceTagView } from "@/lib/media-admin-types";
import { setLibraryItemTags } from "../api";
import { mediaActionErrorText } from "../errors";

const TAG_SEPARATOR_PATTERN = /[,;\r\n\u2028\u2029]/;
const TAG_SPLIT_PATTERN = /[,;\r\n\u2028\u2029]+/;

interface PendingTagName {
  id: number;
  name: string;
}

type DraftChip =
  | { key: string; kind: "existing"; id: string; name: string }
  | { key: string; kind: "pending"; id: number; name: string };

const props = defineProps<{
  mediaId: string;
  label: string;
  assignedTags: MediaReferenceTagView[];
}>();

const emit = defineEmits<{ changed: [] }>();

const savedTags = ref<MediaReferenceTagView[]>([...props.assignedTags]);
const keptExisting = ref<MediaReferenceTagView[]>([]);
const pendingNames = ref<PendingTagName[]>([]);
const inputText = ref("");
const open = ref(false);
const pending = ref(false);
const error = ref<string | null>(null);
const inputEl = ref<HTMLInputElement | null>(null);
const toggleEl = ref<HTMLButtonElement | null>(null);
let nextPendingId = 1;

const inputId = computed(() => `tag-assignment-input-${props.mediaId}`);
const helpId = computed(() => `tag-assignment-help-${props.mediaId}`);

watch(
  () => props.assignedTags,
  (next) => {
    savedTags.value = [...next];
  },
);

const feedbackState = computed<ActionState | null>(() =>
  error.value === null ? null : { success: false, error: error.value },
);

const draftChips = computed<DraftChip[]>(() => [
  ...keptExisting.value.map((tag) => ({
    key: `existing:${tag.id}`,
    kind: "existing" as const,
    id: tag.id,
    name: tag.name,
  })),
  ...pendingNames.value.map((item) => ({
    key: `pending:${item.id}`,
    kind: "pending" as const,
    id: item.id,
    name: item.name,
  })),
]);

function addPendingName(rawName: string): void {
  const name = rawName.trim();
  if (name.length === 0) return;
  if (keptExisting.value.some((tag) => tag.name === name)) return;
  if (pendingNames.value.some((item) => item.name === name)) return;
  pendingNames.value.push({ id: nextPendingId++, name });
}

function splitTagText(text: string): string[] {
  return text
    .split(TAG_SPLIT_PATTERN)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function commitInput(): void {
  if (pending.value) return;
  addPendingName(inputText.value);
  inputText.value = "";
}

function flushInput(): void {
  const names = splitTagText(inputText.value);
  inputText.value = "";
  for (const name of names) addPendingName(name);
}

function focusInput(): void {
  void nextTick(() => {
    inputEl.value?.focus();
  });
}

function focusToggle(): void {
  void nextTick(() => {
    toggleEl.value?.focus();
  });
}

function openDraft(): void {
  keptExisting.value = savedTags.value.map((tag) => ({ ...tag }));
  pendingNames.value = [];
  inputText.value = "";
  error.value = null;
  open.value = true;
  focusInput();
}

function cancel(): void {
  keptExisting.value = [];
  pendingNames.value = [];
  inputText.value = "";
  error.value = null;
  open.value = false;
  focusToggle();
}

function toggleOpen(): void {
  if (pending.value) return;
  if (open.value) {
    cancel();
    return;
  }
  openDraft();
}

function removeChip(chip: DraftChip): void {
  if (pending.value) return;
  if (chip.kind === "existing") {
    keptExisting.value = keptExisting.value.filter((tag) => tag.id !== chip.id);
  } else {
    pendingNames.value = pendingNames.value.filter((item) => item.id !== chip.id);
  }
  focusInput();
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === "," || event.key === ";") {
    event.preventDefault();
    commitInput();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    commitInput();
  }
}

function handlePaste(event: ClipboardEvent): void {
  if (pending.value) return;
  const text = event.clipboardData?.getData("text/plain") ?? "";
  if (!TAG_SEPARATOR_PATTERN.test(text)) return;
  event.preventDefault();
  for (const name of splitTagText(text)) addPendingName(name);
}

async function save(): Promise<void> {
  if (pending.value) return;
  flushInput();
  const tagIds = keptExisting.value.map((tag) => tag.id);
  const tagNames = pendingNames.value.map((item) => item.name);
  pending.value = true;
  error.value = null;
  try {
    const tags = await setLibraryItemTags(props.mediaId, tagIds, tagNames);
    savedTags.value = tags;
    keptExisting.value = [];
    pendingNames.value = [];
    inputText.value = "";
    open.value = false;
    emit("changed");
    focusToggle();
  } catch (caught) {
    error.value = mediaActionErrorText(caught, "Failed to update the library item tags.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="media-tag-assignment">
    <p v-if="savedTags.length === 0" class="media-tag-empty">No tags</p>
    <ul v-else class="media-tag-list media-tag-assigned" :aria-label="`Tags for ${props.label}`">
      <li v-for="tag in savedTags" :key="tag.id" class="media-tag-chip">{{ tag.name }}</li>
    </ul>
    <button
      ref="toggleEl"
      type="button"
      class="btn btn-outline"
      :aria-expanded="open"
      :aria-label="`Edit tags for ${props.label}`"
      :disabled="pending"
      @click="toggleOpen"
    >
      {{ open ? "Close tags" : "Edit tags" }}
    </button>
    <div
      v-if="open"
      class="media-tag-editor"
      role="group"
      :aria-label="`Choose tags for ${props.label}`"
    >
      <ul
        v-if="draftChips.length > 0"
        class="media-tag-list media-tag-draft"
        :aria-label="`Draft tags for ${props.label}`"
      >
        <li v-for="chip in draftChips" :key="chip.key" class="media-tag-chip">
          <span class="media-tag-chip-name">{{ chip.name }}</span>
          <button
            type="button"
            class="media-tag-chip-remove"
            :aria-label="`Remove tag ${chip.name}`"
            :disabled="pending"
            @click="removeChip(chip)"
          >
            ×
          </button>
        </li>
      </ul>
      <form class="media-tag-editor-form" @submit.prevent="save">
        <div class="media-tag-entry-row">
          <div class="form-field media-tag-entry-field">
            <label :for="inputId">Add tag</label>
            <input
              :id="inputId"
              ref="inputEl"
              v-model="inputText"
              type="text"
              autocomplete="off"
              :disabled="pending"
              :aria-describedby="helpId"
              @keydown="handleKeydown"
              @paste="handlePaste"
            />
          </div>
          <button type="button" class="btn btn-outline" :disabled="pending" @click="commitInput">
            Add tag
          </button>
        </div>
        <p :id="helpId" class="media-tag-help">
          Type arbitrary tag names. Separate multiple tags with commas, semicolons, Enter, or
          <strong>Add tag</strong>; tag names cannot contain ASCII commas or semicolons. Names
          matching existing tags are reused and new tags are created when you save. Remove a chip to
          detach that tag; a reference can have at most 32 tags.
        </p>
        <ActionMessage :state="feedbackState" :pending="pending" pending-text="Saving tags..." />
        <div class="form-actions">
          <button type="submit" class="btn btn-outline" :disabled="pending">
            {{ pending ? "Saving..." : "Save tags" }}
          </button>
          <button type="button" class="btn btn-outline" :disabled="pending" @click="cancel">
            Cancel
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.media-tag-assignment {
  min-width: 0;
}
.media-tag-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
}
.media-tag-assigned,
.media-tag-draft {
  flex-direction: row;
  flex-wrap: wrap;
  margin-bottom: 0.4rem;
}
.media-tag-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  min-width: 0;
  padding: 0.1rem 0.4rem 0.1rem 0.5rem;
  border-radius: 9999px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: 0.75rem;
}
.media-tag-chip-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.media-tag-chip-remove {
  flex: 0 0 auto;
  border: 0;
  background: transparent;
  color: var(--color-muted);
  cursor: pointer;
  font: inherit;
  line-height: 1;
  padding: 0.1rem 0.2rem;
}
.media-tag-chip-remove:hover:not(:disabled),
.media-tag-chip-remove:focus-visible {
  color: var(--color-error);
}
.media-tag-chip-remove:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.media-tag-editor {
  margin-top: 0.5rem;
  min-width: 0;
}
.media-tag-editor-form {
  min-width: 0;
}
.media-tag-entry-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-2);
  min-width: 0;
}
.media-tag-entry-field {
  flex: 1 1 10rem;
  min-width: 0;
  max-width: 100%;
}
.media-tag-entry-field input {
  width: 100%;
  min-width: 0;
}
</style>
