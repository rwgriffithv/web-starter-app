<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { parseModerationBlockList } from "@/lib/message-moderation";
import { saveAdminModerationBlockWords } from "../admin-api";
import {
  INVALID_LEXICON_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  UNRECOGNIZED_MESSAGE,
} from "../admin-types";

const props = defineProps<{ revision: number; terms: string }>();
const emit = defineEmits<{ saved: [] }>();

const terms = ref(props.terms);
const state = ref<ActionState | null>(null);
const pending = ref(false);

function onTermsInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement) {
    terms.value = target.value;
  }
}

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  if (!/^[1-9]\d*$/.test(String(props.revision))) {
    state.value = { success: false, error: REQUEST_REJECTED_MESSAGE };
    return;
  }
  const parsedTerms = parseModerationBlockList(terms.value);
  if (parsedTerms === null) {
    state.value = { success: false, error: INVALID_LEXICON_MESSAGE };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const result = await saveAdminModerationBlockWords({
      expectedRevision: String(props.revision),
      terms: terms.value,
    });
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
  <form class="message-form" noValidate @submit.prevent="onSubmit">
    <input type="hidden" name="expectedRevision" :value="String(revision)" />
    <div class="form-field">
      <label for="moderation-block-words">Blocked words</label>
      <textarea
        id="moderation-block-words"
        name="terms"
        rows="16"
        spellcheck="false"
        :value="terms"
        @input="onTermsInput"
      />
      <p class="form-hint">
        Enter one word or phrase per line. Blank lines are ignored; up to 5,000 terms. The message
        service owns term normalization and literal matching; saving replaces the whole block list
        and fails if another admin saved a newer revision first.
      </p>
      <p class="form-hint">
        App-readable (plaintext and managed) messages and display names that match a blocked word
        are rejected without creating a warning or ban; end-to-end encrypted messages are not
        scanned.
      </p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Saving..." : "Save blocked words" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Saving blocked words..."
      success-text="Blocked words saved."
    />
  </form>
</template>
