<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { createConversation } from "../api";
import { explicitContentProtection } from "../conversation-form";
import { displayError, REQUEST_REJECTED_MESSAGE } from "../errors";
import type { ActionResult, MessageGroupLabelConfig } from "../types";

const props = withDefaults(
  defineProps<{
    groups: MessageGroupLabelConfig[];
    defaultMemberLimit?: number | undefined;
  }>(),
  {},
);

const router = useRouter();
const pending = ref(false);
const error = ref<string | null>(null);
const clientKey = ref("");
const label = ref(props.groups[0]?.label ?? "");
const displayName = ref("");
const contentProtection = ref("plaintext");
const initialMembers = ref("");
const memberLimit = ref(String(props.defaultMemberLimit ?? 20));

function rotateClientKey(): void {
  clientKey.value = globalThis.crypto.randomUUID();
}

function onLabelChange(): void {
  rotateClientKey();
}

function onDisplayNameInput(): void {
  rotateClientKey();
}

function onProtectionChange(): void {
  rotateClientKey();
}

function onMembersInput(): void {
  rotateClientKey();
}

function onLimitInput(): void {
  rotateClientKey();
}

function redirectTarget(result: ActionResult, protection: string): string | null {
  if (result.redirectTo !== undefined) return result.redirectTo;
  if (result.groupId === undefined || result.groupId === "") return null;
  const suffix = protection === "e2ee" ? "?setup=1" : "";
  return `/messages/${encodeURIComponent(result.groupId)}${suffix}`;
}

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  try {
    const protection = explicitContentProtection(contentProtection.value);
    if (protection === null) {
      error.value = REQUEST_REJECTED_MESSAGE;
      return;
    }
    if (!clientKey.value) clientKey.value = globalThis.crypto.randomUUID();
    const trimmedLimit = memberLimit.value.trim();
    const parsedLimit = /^\d+$/.test(trimmedLimit) ? Number(trimmedLimit) : undefined;
    const result = await createConversation({
      label: label.value,
      displayName: displayName.value,
      contentProtection: protection,
      initialMembers: initialMembers.value,
      ...(parsedLimit === undefined ? {} : { memberLimit: parsedLimit }),
      clientKey: clientKey.value,
    });
    if (!result.success) {
      error.value = result.error ?? "The conversation could not be created. Try again.";
      if (result.regenerateKey) rotateClientKey();
      return;
    }
    const target = redirectTarget(result, protection);
    if (target !== null) {
      await router.push(target);
      return;
    }
    if (result.error) {
      error.value = result.error;
      return;
    }
    if (result.regenerateKey) rotateClientKey();
  } catch (caught) {
    error.value = displayError(caught, "The conversation could not be created. Try again.");
    rotateClientKey();
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <form class="message-form" @submit.prevent="handleSubmit">
    <input type="hidden" name="clientKey" :value="clientKey" />
    <div class="form-group">
      <label for="conversation-label">Group type</label>
      <select id="conversation-label" v-model="label" name="label" required @change="onLabelChange">
        <option v-for="group in groups" :key="group.label" :value="group.label">
          {{ group.displayName }}
        </option>
      </select>
    </div>
    <div class="form-group">
      <label for="conversation-name">Group name</label>
      <input
        id="conversation-name"
        v-model="displayName"
        name="displayName"
        type="text"
        required
        @input="onDisplayNameInput"
      />
    </div>
    <div class="form-group">
      <label for="conversation-protection">Content protection</label>
      <select
        id="conversation-protection"
        v-model="contentProtection"
        name="contentProtection"
        required
        @change="onProtectionChange"
      >
        <option value="plaintext">Plaintext (server-readable)</option>
        <option value="managed">Managed encryption (app-held key)</option>
        <option value="e2ee">End-to-end encrypted (private; requires setup)</option>
      </select>
      <p class="message-help">
        Content protection is immutable for the conversation. End-to-end encryption requires every
        participant to set up encryption in Message settings first and keeps the membership fixed.
      </p>
    </div>
    <div class="form-group">
      <label for="conversation-members">Initial members (optional for non-encrypted)</label>
      <textarea
        id="conversation-members"
        v-model="initialMembers"
        name="initialMembers"
        rows="2"
        @input="onMembersInput"
      />
      <p class="message-help">Enter usernames separated by commas or new lines.</p>
    </div>
    <div class="form-group">
      <label for="conversation-limit">Member limit</label>
      <input
        id="conversation-limit"
        v-model="memberLimit"
        name="memberLimit"
        type="number"
        min="1"
        @input="onLimitInput"
      />
    </div>
    <button type="submit" class="btn btn-primary" :disabled="pending">
      {{ pending ? "Creating..." : "Create group" }}
    </button>
    <p v-if="error" class="message-error" role="alert">{{ error }}</p>
  </form>
</template>
