<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import { startAdminBroadcast } from "../admin-api";
import {
  UNRECOGNIZED_MESSAGE,
  validateBroadcastContent,
  type BroadcastActionOutcome,
} from "../admin-types";

const emit = defineEmits<{ started: [outcome: BroadcastActionOutcome] }>();

const broadcastId = ref("");
const subject = ref("");
const body = ref("");
const state = ref<BroadcastActionOutcome | null>(null);
const pending = ref(false);
const successText = computed(() => state.value?.message ?? "");

function rotateBroadcastId(): void {
  broadcastId.value = globalThis.crypto.randomUUID();
}

function onSubjectInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    subject.value = target.value;
    rotateBroadcastId();
  }
}

function onBodyInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLTextAreaElement) {
    body.value = target.value;
    rotateBroadcastId();
  }
}

async function onSubmit(): Promise<void> {
  if (pending.value) return;
  const id = broadcastId.value === "" ? globalThis.crypto.randomUUID() : broadcastId.value;
  broadcastId.value = id;
  const validated = validateBroadcastContent(subject.value, body.value);
  if (!validated.ok) {
    state.value = { success: false, error: validated.error };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const outcome = await startAdminBroadcast({
      broadcastId: id,
      subject: validated.subject,
      body: validated.body,
    });
    state.value = outcome;
    if (outcome.success) emit("started", outcome);
  } catch {
    state.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="onSubmit">
    <input type="hidden" name="broadcastId" :value="broadcastId" />
    <div class="form-stack">
      <div class="form-field">
        <label for="broadcast-subject">Subject</label>
        <input
          id="broadcast-subject"
          name="subject"
          type="text"
          :value="subject"
          required
          @input="onSubjectInput"
        />
      </div>
      <div class="form-field">
        <label for="broadcast-body">Message</label>
        <textarea
          id="broadcast-body"
          name="body"
          rows="5"
          :value="body"
          required
          @input="onBodyInput"
        />
        <p class="form-hint">
          Subject 1–200 UTF-8 bytes, message 1–16,384 UTF-8 bytes. Sent as an explicit plaintext
          envelope to all eligible non-sender users; recipient notification preferences and mutes
          decide whether a metadata-only email is queued.
        </p>
      </div>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Starting..." : "Start new broadcast" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Starting a new broadcast and staging its explicit audience..."
      :success-text="successText"
    />
  </form>
</template>
