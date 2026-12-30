<script setup lang="ts">
import { computed, useId } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import type { TagDraft } from "../composables/useTagDraft";

const props = withDefaults(
  defineProps<{
    draft: TagDraft;
    context: "library" | "picker";
    disabled?: boolean;
  }>(),
  {
    disabled: false,
  },
);

const idBase = useId();
const inputId = `${idBase}-upload-tag-input`;
const helpId = `${idBase}-upload-tag-help`;
const titleId = `${idBase}-upload-tag-title`;

const inputText = computed({
  get: () => props.draft.inputText,
  set: (value: string) => {
    props.draft.inputText = value;
  },
});
const chips = computed(() => props.draft.tags);
const pending = computed(() => props.draft.pending);
const locked = computed(() => props.disabled || props.draft.pending);
const feedbackState = computed<ActionState | null>(() =>
  props.draft.error === null ? null : { success: false, error: props.draft.error },
);
const title = computed(() =>
  props.context === "library" ? "Tags for new library entries" : "Tags for the new library entry",
);
const helpText = computed(() =>
  props.context === "library"
    ? "Type a tag name and press Enter or Add tag. New tags are created or reused right away and apply to every accepted file in this upload selection; leave the input empty to upload without tags. Remove a tag with its × button to detach it from the upload. Tags you create stay in the Tags panel even if you remove a chip or an upload fails; a reference can have at most 32 tags."
    : "Type a tag name and press Enter or Add tag. New tags are created or reused right away and apply only to the new library entry; the background target stays untagged. Remove a tag with its × button to detach it from the upload. Tags you create stay in the Tags panel even if an upload fails; a reference can have at most 32 tags.",
);

function bindInput(el: unknown): void {
  props.draft.bindInput(el);
}

function commit(): void {
  if (locked.value) return;
  void props.draft.commitInput();
}

function handleKeydown(event: KeyboardEvent): void {
  if (locked.value) return;
  props.draft.onInputKeydown(event);
}

function removeChip(id: string): void {
  if (locked.value) return;
  props.draft.removeTag(id);
}
</script>

<template>
  <div class="upload-tag-editor" role="group" :aria-labelledby="titleId">
    <p :id="titleId" class="upload-tag-editor-title">{{ title }}</p>
    <p v-if="chips.length === 0" class="media-tag-empty">No tags</p>
    <ul v-else class="media-tag-list media-tag-assigned" aria-label="Upload tags">
      <li v-for="chip in chips" :key="chip.id" class="media-tag-chip">
        <span class="media-tag-chip-name">{{ chip.name }}</span>
        <button
          type="button"
          class="media-tag-chip-remove"
          :aria-label="`Remove tag ${chip.name}`"
          :disabled="locked"
          @click="removeChip(chip.id)"
        >
          ×
        </button>
      </li>
    </ul>
    <div class="media-tag-editor">
      <div class="media-tag-entry-row">
        <div class="form-field media-tag-entry-field">
          <label :for="inputId">Add tag</label>
          <input
            :id="inputId"
            :ref="bindInput"
            v-model="inputText"
            type="text"
            autocomplete="off"
            :disabled="locked"
            :aria-describedby="helpId"
            @keydown="handleKeydown"
          />
        </div>
        <button type="button" class="btn btn-outline" :disabled="locked" @click="commit">
          Add tag
        </button>
      </div>
      <p :id="helpId" class="media-tag-help">{{ helpText }}</p>
      <ActionMessage :state="feedbackState" :pending="pending" pending-text="Adding tag..." />
    </div>
  </div>
</template>
