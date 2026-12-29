<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { saveE2eeDraft } from "@/lib/message-drafts";
import { sendDirectMessage } from "../api";
import { explicitContentProtection } from "../conversation-form";
import { actionFailure, displayError, REQUEST_REJECTED_MESSAGE } from "../errors";
import type { ActionResult } from "../types";

defineProps<{ viewerReady: boolean }>();

const router = useRouter();
const pending = ref(false);
const state = ref<ActionState | null>(null);
const idempotencyKey = ref("");
const clientKey = ref("");
const recipients = ref("");
const displayName = ref("");
const contentProtection = ref("plaintext");
const subject = ref("");
const body = ref("");

function rotateKeys(): void {
  idempotencyKey.value = globalThis.crypto.randomUUID();
  clientKey.value = globalThis.crypto.randomUUID();
}

function onFieldInput(): void {
  rotateKeys();
}

function redirectFor(result: ActionResult, protection: string): string | null {
  if (result.redirectTo !== undefined) return result.redirectTo;
  if (result.groupId === undefined || result.groupId === "") return null;
  const suffix = protection === "e2ee" ? "?setup=1" : "";
  return `/messages/${encodeURIComponent(result.groupId)}${suffix}`;
}

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    const protection = explicitContentProtection(contentProtection.value);
    if (protection === null) {
      state.value = { success: false, error: REQUEST_REJECTED_MESSAGE };
      return;
    }
    if (!idempotencyKey.value) idempotencyKey.value = globalThis.crypto.randomUUID();
    if (!clientKey.value) clientKey.value = globalThis.crypto.randomUUID();
    const result = await sendDirectMessage({
      recipients: recipients.value,
      displayName: displayName.value,
      contentProtection: protection,
      subject: subject.value,
      body: body.value,
      idempotencyKey: idempotencyKey.value,
      clientKey: clientKey.value,
    });
    if (!result.success) {
      state.value = {
        success: false,
        error: result.error ?? "The conversation could not be started. Try again.",
      };
      if (result.regenerateKey) rotateKeys();
      return;
    }
    const target = redirectFor(result, protection);
    if (target !== null) {
      if (result.groupId !== undefined && protection === "e2ee") {
        saveE2eeDraft(result.groupId, { subject: subject.value, body: body.value });
      }
      await router.push(target);
      return;
    }
    if (result.error) {
      state.value = { success: false, error: result.error };
      return;
    }
    if (result.regenerateKey) rotateKeys();
  } catch (caught) {
    const failure = actionFailure("direct send", caught, "send");
    state.value = {
      success: false,
      error:
        failure.error === "The message action could not be completed."
          ? displayError(caught, "The conversation could not be started. Try again.")
          : failure.error,
    };
    if (failure.regenerateKey) rotateKeys();
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="handleSubmit">
    <input type="hidden" name="idempotencyKey" :value="idempotencyKey" />
    <input type="hidden" name="clientKey" :value="clientKey" />
    <div class="form-stack">
      <div class="form-field">
        <label for="new-recipients">Recipients (usernames)</label>
        <textarea
          id="new-recipients"
          v-model="recipients"
          name="recipients"
          rows="2"
          placeholder="alice, bob"
          required
          @input="onFieldInput"
        />
        <p class="form-hint">Enter one or more usernames separated by commas or new lines.</p>
      </div>
      <div class="form-field">
        <label for="new-display-name">Conversation title (optional)</label>
        <input
          id="new-display-name"
          v-model="displayName"
          name="displayName"
          type="text"
          placeholder="Default direct conversation title"
          @input="onFieldInput"
        />
      </div>
      <div class="form-field">
        <label for="new-protection">Content protection</label>
        <select
          id="new-protection"
          v-model="contentProtection"
          name="contentProtection"
          required
          @change="onFieldInput"
        >
          <option value="plaintext">Plaintext (server-readable)</option>
          <option value="managed">Managed encryption (app-held key)</option>
          <option value="e2ee">End-to-end encrypted (private; requires setup)</option>
        </select>
        <p class="form-hint">
          Choose deliberately: content protection is fixed for the conversation. End-to-end
          encryption is the most private option; every participant must finish encryption setup
          before the conversation can receive messages, and membership is fixed.
        </p>
        <p v-if="!viewerReady" class="message-notice">
          Your encryption identity and backup are not ready yet. Finish E2EE setup in Message
          settings before choosing end-to-end encryption.
        </p>
      </div>
      <div class="form-field">
        <label for="new-subject">Subject</label>
        <input
          id="new-subject"
          v-model="subject"
          name="subject"
          type="text"
          required
          @input="onFieldInput"
        />
      </div>
      <div class="form-field">
        <label for="new-body">Message</label>
        <textarea
          id="new-body"
          v-model="body"
          name="body"
          rows="5"
          required
          @input="onFieldInput"
        />
      </div>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Starting direct message..." : "Start direct message" }}
      </button>
    </div>
    <ActionMessage :state="state" :pending="pending" pending-text="Starting direct message..." />
  </form>
</template>
