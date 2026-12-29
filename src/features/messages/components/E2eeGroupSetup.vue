<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import {
  assertE2eeSupport,
  createGroupKeyAndWraps,
  loadLocalIdentity,
  unwrapGroupKey,
} from "@/lib/message-crypto-browser";
import type { MessageWrapFields } from "@/lib/message-crypto-protocol";
import { fetchWrapSetup, submitInitialWraps, submitWrapRepairs } from "../api";
import { messageActionErrorMessage, UNRECOGNIZED_MESSAGE } from "../errors";

const props = defineProps<{
  groupId: string;
  viewerAuthSub: string;
  isOwner: boolean;
  coverageComplete: boolean;
  ownWrap: MessageWrapFields | null;
  autoStart?: boolean;
}>();

const emit = defineEmits<{ updated: [] }>();

const busy = ref(false);
const message = ref<string | null>(null);
const error = ref<string | null>(null);
let attempted = false;

function setupErrorMessage(caught: unknown): string {
  const mapped = messageActionErrorMessage(caught);
  if (mapped !== UNRECOGNIZED_MESSAGE) return mapped;
  return "Encryption setup could not finish on this device. Reload and try again.";
}

async function runSetup(): Promise<void> {
  busy.value = true;
  error.value = null;
  message.value = null;
  try {
    await assertE2eeSupport();
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (!local) {
      error.value = "Set up or restore your encryption identity in Message settings first.";
      return;
    }
    const context = await fetchWrapSetup(props.groupId);
    if (!context.ok) {
      error.value = context.error ?? "Encryption setup could not be loaded right now.";
      return;
    }
    const members = context.members ?? [];
    if (members.length > 0 && members.every((member) => member.hasWrap)) {
      if (!props.coverageComplete) {
        error.value =
          "Conversation encryption keys are stale for one or more members. Start a new encrypted conversation; old keys are not replaced automatically.";
        return;
      }
      message.value = "Conversation keys are ready.";
      emit("updated");
      return;
    }
    const missing = members.filter((member) => !member.hasWrap);
    if ((context.existingWrapCount ?? 0) === 0) {
      if (!props.isOwner) {
        error.value = "Ask a conversation owner to finish encryption setup.";
        return;
      }
      const recipients = members.map((member) => ({
        recipientAuthSub: member.participantSubject,
        publicIdentity: member.publicIdentityJson,
      }));
      const created = await createGroupKeyAndWraps({
        groupId: props.groupId,
        creatorAuthSub: props.viewerAuthSub,
        recipients,
      });
      const saved = await submitInitialWraps(props.groupId, created.wraps);
      if (!saved.success || saved.ok === false) {
        error.value = saved.error ?? "Encryption setup could not be saved.";
        return;
      }
      message.value = "Encryption keys created for this conversation.";
      emit("updated");
      return;
    }
    if (!props.ownWrap) {
      error.value =
        "Your key for this conversation is missing on this account. Restore your identity or ask a member to repair your key.";
      return;
    }
    const groupKey = await unwrapGroupKey(props.ownWrap, local.privateIdentity);
    const recipients = missing.map((member) => ({
      recipientAuthSub: member.participantSubject,
      publicIdentity: member.publicIdentityJson,
    }));
    const created = await createGroupKeyAndWraps({
      groupId: props.groupId,
      creatorAuthSub: props.viewerAuthSub,
      recipients,
      groupKey,
    });
    const saved = await submitWrapRepairs(props.groupId, created.wraps);
    if (!saved.success || saved.ok === false) {
      error.value = saved.error ?? "Encryption key repair could not be saved.";
      return;
    }
    message.value = "Missing conversation keys repaired.";
    emit("updated");
  } catch (caught) {
    error.value = setupErrorMessage(caught);
  } finally {
    busy.value = false;
  }
}

function maybeAutoStart(): void {
  if (props.autoStart && props.isOwner && !attempted) {
    attempted = true;
    void runSetup();
  }
}

onMounted(maybeAutoStart);
watch(() => [props.autoStart, props.isOwner], maybeAutoStart);
</script>

<template>
  <p v-if="coverageComplete" class="message-notice">
    End-to-end encryption keys are ready for all members.
  </p>
  <section v-else class="message-section" aria-label="Encryption setup">
    <h2>Finish encryption setup</h2>
    <p class="message-help">
      This encrypted conversation needs one group key wrapped for every member before a message can
      be sent. Missing and stale keys block sends; no plaintext fallback is offered.
    </p>
    <button type="button" class="btn btn-primary" :disabled="busy" @click="runSetup">
      {{ busy ? "Finishing setup..." : "Create or repair conversation keys" }}
    </button>
    <p v-if="error" class="message-error" role="alert">{{ error }}</p>
    <p v-else-if="message" class="message-status" role="status">{{ message }}</p>
  </section>
</template>
