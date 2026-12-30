import { nextTick, reactive } from "vue";
import { MEDIA_MAX_REFERENCE_TAGS, type MediaReferenceTagView } from "@/lib/media-admin-types";
import { createLibraryTag } from "../api";
import { mediaActionErrorText } from "../errors";

export const TOO_MANY_TAGS_MESSAGE = "A reference can have at most 32 tags.";

export interface TagDraft {
  tags: MediaReferenceTagView[];
  inputText: string;
  pending: boolean;
  error: string | null;
  bindInput(el: unknown): void;
  commitInput(): Promise<boolean>;
  removeTag(id: string): void;
  reset(tags?: readonly MediaReferenceTagView[]): void;
  onInputKeydown(event: KeyboardEvent): void;
  focusInput(): void;
  setError(error: string | null): void;
}

/**
 * Shared tag chip/input mechanics for card and upload editors. Open/cancel/save
 * and upload batch/clear lifecycles stay with the component that owns them.
 */
export function useTagDraft(): TagDraft {
  let inputEl: HTMLInputElement | null = null;

  const state = reactive<TagDraft>({
    tags: [],
    inputText: "",
    pending: false,
    error: null,
    bindInput(el) {
      inputEl = el instanceof HTMLInputElement ? el : null;
    },
    async commitInput() {
      if (state.pending) return false;
      const name = state.inputText.trim();
      if (name.length === 0) {
        state.inputText = "";
        state.error = null;
        focusInput();
        return true;
      }
      if (state.tags.some((tag) => tag.name === name)) {
        state.inputText = "";
        state.error = null;
        focusInput();
        return true;
      }
      if (state.tags.length >= MEDIA_MAX_REFERENCE_TAGS) {
        state.error = TOO_MANY_TAGS_MESSAGE;
        return false;
      }
      state.pending = true;
      state.error = null;
      let succeeded = false;
      try {
        const tag = await createLibraryTag(name);
        const existingIndex = state.tags.findIndex((item) => item.id === tag.id);
        if (existingIndex >= 0) {
          state.tags = state.tags.map((item, index) =>
            index === existingIndex ? { id: item.id, name: tag.name } : item,
          );
        } else {
          state.tags = [...state.tags, { id: tag.id, name: tag.name }];
        }
        state.inputText = "";
        succeeded = true;
      } catch (caught) {
        state.error = mediaActionErrorText(caught, "Failed to create the tag.");
      } finally {
        state.pending = false;
      }
      if (succeeded) focusInput();
      return succeeded;
    },
    removeTag(id) {
      if (state.pending) return;
      state.tags = state.tags.filter((tag) => tag.id !== id);
      focusInput();
    },
    reset(tags = []) {
      state.tags = tags.map((tag) => ({ ...tag }));
      state.inputText = "";
      state.error = null;
    },
    onInputKeydown(event) {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (state.pending) return;
      void state.commitInput();
    },
    focusInput() {
      void nextTick(() => {
        inputEl?.focus();
      });
    },
    setError(error) {
      state.error = error;
    },
  });

  function focusInput(): void {
    state.focusInput();
  }

  return state;
}
