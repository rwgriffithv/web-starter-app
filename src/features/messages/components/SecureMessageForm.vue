<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  validateMessageStructuredPayload,
  type MessageContentProtection,
  type MessageWrapFields,
} from "@/lib/message-crypto-protocol";
import {
  assertE2eeSupport,
  encryptE2eeEnvelope,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import {
  clearE2eeDraft,
  parseE2eeDraft,
  readE2eeDraftRaw,
  subscribeE2eeDraft,
} from "@/lib/message-drafts";
import { UNRECOGNIZED_MESSAGE } from "../errors";
import type { ActionResult, SecureSubmitPayload } from "../types";

const props = withDefaults(
  defineProps<{
    submit: (payload: SecureSubmitPayload) => Promise<ActionResult>;
    effectiveProtection: MessageContentProtection;
    sourceApp: string;
    viewerAuthSub: string;
    groupId?: string | undefined;
    rootMessageId?: string | undefined;
    ownWrap?: MessageWrapFields | null | undefined;
    initialSubject?: string;
    submitLabel?: string;
    showThreadLabel?: boolean;
    threadLabels?: Array<{ label: string; displayName: string }>;
    replyToOptions?: Array<{ value: string; label: string }>;
    initialReplyToMessageId?: string | undefined;
    disabledMessage?: string | undefined;
  }>(),
  {
    initialSubject: "",
    submitLabel: "Send",
    showThreadLabel: false,
    threadLabels: () => [],
    replyToOptions: () => [],
  },
);

const emit = defineEmits<{ sent: [] }>();
const router = useRouter();
const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

const pending = ref(false);
const state = ref<ActionState | null>(null);
const successText = ref("");
const subject = ref(props.initialSubject);
const body = ref("");
const idempotencyKey = ref("");
const threadLabel = ref("");
const replyToMessageId = ref(
  props.initialReplyToMessageId !== undefined &&
    props.replyToOptions.some((option) => option.value === props.initialReplyToMessageId)
    ? props.initialReplyToMessageId
    : "",
);
const domKey = computed(() => idempotencyKey.value || reactId);
const draftRaw = ref<string | null>(
  props.groupId === undefined ? null : readE2eeDraftRaw(props.groupId),
);
const pendingDraft = computed(() => parseE2eeDraft(draftRaw.value));
const draftResolved = ref(false);
let unsubscribeDraft: (() => void) | null = null;

function refreshDraft(): void {
  draftRaw.value = props.groupId === undefined ? null : readE2eeDraftRaw(props.groupId);
}

onMounted(() => {
  unsubscribeDraft = subscribeE2eeDraft(refreshDraft);
  refreshDraft();
});

onBeforeUnmount(() => {
  unsubscribeDraft?.();
});

watch(
  () => props.groupId,
  () => {
    draftResolved.value = false;
    refreshDraft();
  },
);

function newKey(): string {
  return globalThis.crypto.randomUUID();
}

function restoreDraft(): void {
  const draft = pendingDraft.value;
  if (draft === null || props.groupId === undefined) return;
  subject.value = draft.subject;
  body.value = draft.body;
  clearE2eeDraft(props.groupId);
  draftRaw.value = null;
  draftResolved.value = true;
}

function discardDraft(): void {
  if (props.groupId !== undefined) clearE2eeDraft(props.groupId);
  draftRaw.value = null;
  draftResolved.value = true;
}

function friendlyCryptoError(caught: unknown): string {
  if (caught instanceof MessageProtocolError) {
    if (caught.code === "payload_too_large") {
      return "Message content exceeds the payload limits.";
    }
    if (caught.code === "invalid_backup" || caught.code === "invalid_wrap") {
      return "Your encryption key could not be opened on this device. Restore your identity in Message settings.";
    }
    if (caught.code === "invalid_payload") {
      return "Check the subject and message content and try again.";
    }
  }
  return "The encrypted message could not be prepared on this device.";
}

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  successText.value = "";
  try {
    let contentEnvelope: string | undefined;
    if (props.effectiveProtection === "e2ee") {
      if (!props.groupId) {
        state.value = { success: false, error: "End-to-end encryption requires a conversation." };
        return;
      }
      if (!props.ownWrap) {
        state.value = {
          success: false,
          error:
            "No conversation encryption key is available on this device. Finish encryption setup or ask a member to repair your key.",
        };
        return;
      }
      await assertE2eeSupport();
      const local = await loadLocalIdentity(props.viewerAuthSub);
      if (!local) {
        state.value = {
          success: false,
          error:
            "No encryption identity is stored in this browser. Restore it in Message settings first.",
        };
        return;
      }
      const payload = validateMessageStructuredPayload({
        kind: "demo_note",
        subject: subject.value,
        body: body.value,
      });
      const groupKey = await unwrapGroupKey(props.ownWrap, local.privateIdentity);
      contentEnvelope = await encryptE2eeEnvelope(payload, groupKey, {
        sourceApp: props.sourceApp,
        groupId: props.groupId,
        ...(props.rootMessageId === undefined ? {} : { rootMessageId: props.rootMessageId }),
      });
    }
    let submitKey = idempotencyKey.value;
    if (!submitKey) {
      submitKey = newKey();
      idempotencyKey.value = submitKey;
    }
    const payload: SecureSubmitPayload = {
      subject: subject.value,
      body: body.value,
      contentProtection: props.effectiveProtection,
      idempotencyKey: submitKey,
      ...(contentEnvelope === undefined ? {} : { contentEnvelope }),
      ...(props.showThreadLabel && threadLabel.value !== "" ? { label: threadLabel.value } : {}),
      ...(props.replyToOptions.length > 0 && replyToMessageId.value !== ""
        ? { replyToMessageId: replyToMessageId.value }
        : {}),
    };
    const result = await props.submit(payload);
    if (!result.success) {
      state.value = {
        success: false,
        error: result.error ?? UNRECOGNIZED_MESSAGE,
      };
      if (result.regenerateKey) idempotencyKey.value = newKey();
      if (result.threadId) {
        await router.push(`/messages/threads/${encodeURIComponent(result.threadId)}`);
      }
      return;
    }
    if (result.threadId) {
      await router.push(`/messages/threads/${encodeURIComponent(result.threadId)}`);
      return;
    }
    successText.value = result.message ?? "Message sent.";
    state.value = { success: true };
    body.value = "";
    subject.value = props.initialSubject;
    threadLabel.value = "";
    replyToMessageId.value = "";
    idempotencyKey.value = newKey();
    if (props.groupId !== undefined) {
      clearE2eeDraft(props.groupId);
      draftRaw.value = null;
    }
    emit("sent");
  } catch (caught) {
    state.value = { success: false, error: friendlyCryptoError(caught) };
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <p v-if="disabledMessage !== undefined" class="message-notice">{{ disabledMessage }}</p>
  <form v-else class="message-form" @submit.prevent="handleSubmit">
    <div v-if="pendingDraft !== null && !draftResolved" class="message-notice" role="status">
      <p>
        You composed a message that was not sent yet: starting this encrypted conversation had to
        finish encryption setup first.
      </p>
      <p class="message-meta-line">
        <strong>{{ pendingDraft.subject }}</strong>
      </p>
      <p class="message-actions">
        <button type="button" class="btn btn-outline" @click="restoreDraft">
          Restore unsent message
        </button>
        <button type="button" class="btn btn-outline" @click="discardDraft">Discard</button>
      </p>
    </div>
    <div class="form-stack">
      <div class="form-field">
        <label :for="`subject-${domKey}`">Subject</label>
        <input
          :id="`subject-${domKey}`"
          v-model="subject"
          name="subject"
          type="text"
          :maxlength="MESSAGE_SUBJECT_MAX_BYTES"
          required
        />
      </div>
      <div class="form-field">
        <label :for="`body-${domKey}`">Message</label>
        <textarea
          :id="`body-${domKey}`"
          v-model="body"
          name="body"
          rows="4"
          :maxlength="MESSAGE_BODY_MAX_BYTES"
          required
        />
      </div>
      <div v-if="showThreadLabel" class="form-field">
        <label :for="`thread-label-${domKey}`">Thread label (optional)</label>
        <select :id="`thread-label-${domKey}`" v-model="threadLabel" name="label">
          <option value="">No label</option>
          <option v-for="label in threadLabels" :key="label.label" :value="label.label">
            {{ label.displayName }}
          </option>
        </select>
      </div>
      <div v-if="replyToOptions.length > 0" class="form-field">
        <label :for="`reply-to-${domKey}`">Reply context (optional)</label>
        <select :id="`reply-to-${domKey}`" v-model="replyToMessageId" name="replyToMessageId">
          <option value="">No quote context</option>
          <option v-for="option in replyToOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </div>
      <p class="form-hint">Protection: {{ effectiveProtection }}</p>
    </div>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Sending..." : submitLabel }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="pending"
      pending-text="Sending message..."
      :success-text="successText"
    />
  </form>
</template>
