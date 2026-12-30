<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import type { MediaReferenceTagView } from "@/lib/media-admin-types";
import { ApiError, setLibraryItemTags } from "../api";
import { useTagDraft } from "../composables/useTagDraft";
import { mediaActionErrorText } from "../errors";

const props = defineProps<{
  mediaId: string;
  label: string;
  assignedTags: MediaReferenceTagView[];
}>();

const emit = defineEmits<{ changed: [] }>();

const savedTags = ref<MediaReferenceTagView[]>([...props.assignedTags]);
const open = ref(false);
const saving = ref(false);
const toggleEl = ref<HTMLButtonElement | null>(null);
const draft = useTagDraft();

const inputId = computed(() => `tag-assignment-input-${props.mediaId}`);
const helpId = computed(() => `tag-assignment-help-${props.mediaId}`);
const busy = computed(() => draft.pending || saving.value);
const pendingText = computed(() => (draft.pending ? "Adding tag..." : "Saving tags..."));

watch(
  () => props.assignedTags,
  (next) => {
    savedTags.value = [...next];
  },
);

const feedbackState = computed<ActionState | null>(() =>
  draft.error === null ? null : { success: false, error: draft.error },
);

const displayChips = computed<MediaReferenceTagView[]>(() =>
  open.value ? draft.tags : savedTags.value,
);

function bindInput(el: unknown): void {
  draft.bindInput(el);
}

function focusToggle(): void {
  void nextTick(() => {
    toggleEl.value?.focus();
  });
}

function openDraft(): void {
  draft.reset(savedTags.value);
  open.value = true;
  draft.focusInput();
}

function cancel(): void {
  if (busy.value) return;
  draft.reset([]);
  open.value = false;
  focusToggle();
}

function toggleOpen(): void {
  if (busy.value) return;
  if (open.value && !draft.pending) {
    cancel();
    return;
  }
  openDraft();
}

function removeChip(id: string): void {
  if (busy.value) return;
  draft.removeTag(id);
}

function commitInput(): void {
  if (busy.value) return;
  void draft.commitInput();
}

function handleKeydown(event: KeyboardEvent): void {
  if (busy.value) return;
  draft.onInputKeydown(event);
}

async function save(): Promise<void> {
  if (busy.value) return;
  saving.value = true;
  draft.setError(null);
  try {
    const resolved = await draft.commitInput();
    if (!resolved) return;
    draft.setError(null);
    const tagIds = draft.tags.map((tag) => tag.id);
    const tags = await setLibraryItemTags(props.mediaId, tagIds);
    savedTags.value = tags;
    draft.reset([]);
    open.value = false;
    emit("changed");
    focusToggle();
  } catch (caught) {
    const message = mediaActionErrorText(caught, "Failed to update the library item tags.");
    draft.setError(
      caught instanceof ApiError && caught.code === "invalid_tag_id"
        ? `${message} Remove the unavailable tag or cancel and reopen to refresh.`
        : message,
    );
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div
    class="media-tag-assignment"
    :role="open ? 'group' : undefined"
    :aria-label="open ? `Choose tags for ${props.label}` : undefined"
  >
    <p v-if="displayChips.length === 0" class="media-tag-empty">No tags</p>
    <ul v-else class="media-tag-list media-tag-assigned" :aria-label="`Tags for ${props.label}`">
      <li v-for="chip in displayChips" :key="chip.id" class="media-tag-chip">
        <span class="media-tag-chip-name">{{ chip.name }}</span>
        <button
          v-if="open"
          type="button"
          class="media-tag-chip-remove"
          :aria-label="`Remove tag ${chip.name}`"
          :disabled="busy"
          @click="removeChip(chip.id)"
        >
          ×
        </button>
      </li>
    </ul>
    <button
      ref="toggleEl"
      type="button"
      class="btn btn-outline"
      :aria-expanded="open"
      :aria-label="`Edit tags for ${props.label}`"
      :disabled="busy"
      @click="toggleOpen"
    >
      {{ open ? "Close tags" : "Edit tags" }}
    </button>
    <div v-if="open" class="media-tag-editor">
      <form class="media-tag-editor-form" @submit.prevent="save">
        <div class="media-tag-entry-row">
          <div class="form-field media-tag-entry-field">
            <label :for="inputId">Add tag</label>
            <input
              :id="inputId"
              :ref="bindInput"
              v-model="draft.inputText"
              type="text"
              autocomplete="off"
              :disabled="busy"
              :aria-describedby="helpId"
              @keydown="handleKeydown"
            />
          </div>
          <button type="button" class="btn btn-outline" :disabled="busy" @click="commitInput">
            Add tag
          </button>
        </div>
        <p :id="helpId" class="media-tag-help">
          Type a tag name and press Enter or <strong>Add tag</strong>. Matching tags are reused and
          new tags are created right away; tags you create stay in the Tags panel even if you
          cancel. Remove a tag with its × button to detach it from this item without deleting the
          definition; a reference can have at most 32 tags.
        </p>
        <ActionMessage :state="feedbackState" :pending="busy" :pending-text="pendingText" />
        <div class="form-actions">
          <button type="submit" class="btn btn-outline" :disabled="busy">
            {{ saving ? "Saving..." : "Save tags" }}
          </button>
          <button type="button" class="btn btn-outline" :disabled="busy" @click="cancel">
            Cancel
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
