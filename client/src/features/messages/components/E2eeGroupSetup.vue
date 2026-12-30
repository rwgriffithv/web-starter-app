<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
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
const state = ref<ActionState | null>(null);
const successText = ref("");
let attempted = false;

function fail(error: string): void {
  state.value = { success: false, error };
}

function succeed(message: string): void {
  successText.value = message;
  state.value = { success: true };
}

function setupErrorMessage(caught: unknown): string {
  const mapped = messageActionErrorMessage(caught);
  if (mapped !== UNRECOGNIZED_MESSAGE) return mapped;
  return "Encryption setup could not finish on this device. Reload and try again.";
}

async function runSetup(): Promise<void> {
  busy.value = true;
  state.value = null;
  successText.value = "";
  try {
    await assertE2eeSupport();
    const local = await loadLocalIdentity(props.viewerAuthSub);
    if (!local) {
      fail("Set up or restore your encryption identity in Message settings first.");
      return;
    }
    const context = await fetchWrapSetup(props.groupId);
    if (!context.ok) {
      fail(context.error ?? "Encryption setup could not be loaded right now.");
      return;
    }
    const members = context.members ?? [];
    if (members.length > 0 && members.every((member) => member.hasWrap)) {
      if (!props.coverageComplete) {
        fail(
          "Conversation encryption keys are stale for one or more members. Start a new encrypted conversation; old keys are not replaced automatically.",
        );
        return;
      }
      succeed("Conversation keys are ready.");
      emit("updated");
      return;
    }
    const missing = members.filter((member) => !member.hasWrap);
    if ((context.existingWrapCount ?? 0) === 0) {
      if (!props.isOwner) {
        fail("Ask a conversation owner to finish encryption setup.");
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
        fail(saved.error ?? "Encryption setup could not be saved.");
        return;
      }
      succeed("Encryption keys created for this conversation.");
      emit("updated");
      return;
    }
    if (!props.ownWrap) {
      fail(
        "Your key for this conversation is missing on this account. Restore your identity or ask a member to repair your key.",
      );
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
      fail(saved.error ?? "Encryption key repair could not be saved.");
      return;
    }
    succeed("Missing conversation keys repaired.");
    emit("updated");
  } catch (caught) {
    fail(setupErrorMessage(caught));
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
    <div class="form-actions">
      <button type="button" class="btn btn-primary" :disabled="busy" @click="runSetup">
        {{ busy ? "Finishing setup..." : "Create or repair conversation keys" }}
      </button>
    </div>
    <ActionMessage
      :state="state"
      :pending="busy"
      pending-text="Finishing encryption setup..."
      :success-text="successText"
    />
  </section>
</template>
