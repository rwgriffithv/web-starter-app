<script setup lang="ts">
import { computed, ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import {
  banUser,
  banUserFromMessaging,
  createVerificationLink,
  deleteUser,
  mapUserActionError,
  unbanUser,
  unbanUserFromMessaging,
  warnUserFromMessaging,
} from "../api";
import { formatUtcTimestamp } from "../format";
import type { AdminUserRow } from "../types";

const props = defineProps<{
  user: AdminUserRow;
  isSelf: boolean;
  messageConfigured: boolean;
}>();
const emit = defineEmits<{ changed: [] }>();

const banDuration = ref("86400");
const banPending = ref(false);
const banState = ref<ActionState | null>(null);

const unbanPending = ref(false);
const unbanState = ref<ActionState | null>(null);

const warningReason = ref("");
const warnPending = ref(false);
const warnState = ref<ActionState | null>(null);

const messagingBanDuration = ref("86400");
const messagingBanReason = ref("");
const messagingBanPending = ref(false);
const messagingBanState = ref<ActionState | null>(null);

const messagingUnbanPending = ref(false);
const messagingUnbanState = ref<ActionState | null>(null);

const linkPending = ref(false);
const linkState = ref<ActionState | null>(null);
const verificationLink = ref<string | null>(null);

const removePending = ref(false);
const removeState = ref<ActionState | null>(null);

const isBanned = computed(
  () => props.user.bannedUntil !== null && props.user.bannedUntil > Math.floor(Date.now() / 1000),
);

async function submitBan(): Promise<void> {
  if (props.isSelf || banPending.value) return;
  if (
    !window.confirm(
      `Ban user "${props.user.username}"? They will be signed out everywhere until the ban lifts.`,
    )
  ) {
    return;
  }
  banPending.value = true;
  banState.value = null;
  try {
    await banUser(props.user.sub, Number(banDuration.value));
    banState.value = { success: true };
    emit("changed");
  } catch (caught) {
    banState.value = {
      success: false,
      error: mapUserActionError(caught, "Failed to ban the user."),
    };
  } finally {
    banPending.value = false;
  }
}

async function submitUnban(): Promise<void> {
  if (unbanPending.value) return;
  unbanPending.value = true;
  unbanState.value = null;
  try {
    await unbanUser(props.user.sub);
    unbanState.value = { success: true };
    emit("changed");
  } catch (caught) {
    unbanState.value = {
      success: false,
      error: mapUserActionError(caught, "Failed to unban the user."),
    };
  } finally {
    unbanPending.value = false;
  }
}

async function submitWarning(): Promise<void> {
  if (props.isSelf || warnPending.value) return;
  if (!window.confirm(`Send a messaging moderation warning to "${props.user.username}"?`)) {
    return;
  }
  warnPending.value = true;
  warnState.value = null;
  try {
    await warnUserFromMessaging(props.user.sub, warningReason.value);
    warnState.value = { success: true };
    warningReason.value = "";
    emit("changed");
  } catch (caught) {
    warnState.value = {
      success: false,
      error: mapUserActionError(caught, "The warning could not be sent."),
    };
  } finally {
    warnPending.value = false;
  }
}

async function submitMessagingBan(): Promise<void> {
  if (props.isSelf || messagingBanPending.value) return;
  if (
    !window.confirm(
      `Ban "${props.user.username}" from messaging? They can still sign in and read messages, but cannot send or change conversations until the ban ends. This does not ban their account.`,
    )
  ) {
    return;
  }
  messagingBanPending.value = true;
  messagingBanState.value = null;
  try {
    const reason = messagingBanReason.value.trim();
    await banUserFromMessaging(
      props.user.sub,
      Number(messagingBanDuration.value),
      reason === "" ? undefined : reason,
    );
    messagingBanState.value = { success: true };
    messagingBanReason.value = "";
    emit("changed");
  } catch (caught) {
    messagingBanState.value = {
      success: false,
      error: mapUserActionError(caught, "The messaging ban could not be applied."),
    };
  } finally {
    messagingBanPending.value = false;
  }
}

async function submitMessagingUnban(): Promise<void> {
  if (messagingUnbanPending.value) return;
  if (!window.confirm(`Remove the messaging ban for "${props.user.username}"?`)) return;
  messagingUnbanPending.value = true;
  messagingUnbanState.value = null;
  try {
    await unbanUserFromMessaging(props.user.sub);
    messagingUnbanState.value = { success: true };
    emit("changed");
  } catch (caught) {
    messagingUnbanState.value = {
      success: false,
      error: mapUserActionError(caught, "The messaging ban could not be removed."),
    };
  } finally {
    messagingUnbanPending.value = false;
  }
}

async function createLink(): Promise<void> {
  if (linkPending.value) return;
  linkPending.value = true;
  linkState.value = null;
  verificationLink.value = null;
  try {
    verificationLink.value = await createVerificationLink(props.user.sub);
  } catch (caught) {
    linkState.value = {
      success: false,
      error: mapUserActionError(caught, "Failed to create the verification link."),
    };
  } finally {
    linkPending.value = false;
  }
}

async function submitRemove(): Promise<void> {
  if (props.isSelf || removePending.value) return;
  if (
    !window.confirm(
      `Remove user "${props.user.username}"? This revokes all of their sessions and keeps the username reserved. Delete it permanently from Deleted accounts to free it.`,
    )
  ) {
    return;
  }
  removePending.value = true;
  removeState.value = null;
  try {
    await deleteUser(props.user.sub);
    removeState.value = { success: true };
    emit("changed");
  } catch (caught) {
    removeState.value = {
      success: false,
      error: mapUserActionError(caught, "Failed to remove the user."),
    };
  } finally {
    removePending.value = false;
  }
}

function onBan(): void {
  void submitBan();
}
function onUnban(): void {
  void submitUnban();
}
function onWarning(): void {
  void submitWarning();
}
function onMessagingBan(): void {
  void submitMessagingBan();
}
function onMessagingUnban(): void {
  void submitMessagingUnban();
}
function onCreateLink(): void {
  void createLink();
}
function onRemove(): void {
  void submitRemove();
}
</script>

<template>
  <div class="row-actions">
    <form v-if="isBanned && props.user.bannedUntil !== null" @submit.prevent="onUnban">
      <span class="ban-until"
        >Banned until {{ new Date(props.user.bannedUntil * 1000).toLocaleString() }}</span
      >
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="unbanPending"
        :title="`Unban ${props.user.username}`"
      >
        {{ unbanPending ? "Unbanning..." : "Unban" }}
      </button>
      <ActionMessage
        :state="unbanState"
        :pending="unbanPending"
        pending-text="Unbanning user..."
        success-text="Done."
      />
    </form>
    <form v-else @submit.prevent="onBan">
      <select
        v-model="banDuration"
        name="durationSeconds"
        aria-label="Ban duration"
        class="inline-select"
      >
        <option value="3600">1 hour</option>
        <option value="86400">24 hours</option>
        <option value="604800">7 days</option>
        <option value="2592000">30 days</option>
      </select>
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="banPending || props.isSelf"
        :title="props.isSelf ? 'You cannot ban your own account.' : `Ban ${props.user.username}`"
      >
        {{ banPending ? "Banning..." : "Ban" }}
      </button>
      <p v-if="props.isSelf" class="self-hint">
        You cannot ban your own account. Another admin must ban it if needed.
      </p>
      <ActionMessage
        :state="banState"
        :pending="banPending"
        pending-text="Banning user..."
        success-text="Done."
      />
    </form>

    <div v-if="props.messageConfigured" class="moderation-controls">
      <div class="moderation-heading">Messaging moderation (web app remains available)</div>
      <div class="moderation-status">
        <span
          v-if="props.user.moderation?.activeBan"
          class="badge badge-warning"
          :title="
            props.user.moderation.activeBan.reason
              ? `Reason: ${props.user.moderation.activeBan.reason}`
              : undefined
          "
        >
          Messaging banned until
          {{ formatUtcTimestamp(props.user.moderation.activeBan.bannedUntil) }}
        </span>
        <span v-else class="moderation-muted">No active messaging ban</span>
        <span v-if="(props.user.moderation?.totalWarnings ?? 0) > 0" class="moderation-muted">
          {{ props.user.moderation?.unacknowledgedWarnings ?? 0 }} unacknowledged /
          {{ props.user.moderation?.totalWarnings ?? 0 }} warning{{
            (props.user.moderation?.totalWarnings ?? 0) === 1 ? "" : "s"
          }}
        </span>
      </div>

      <form @submit.prevent="onWarning">
        <input
          v-model="warningReason"
          type="text"
          name="warningReason"
          :aria-label="`Warning reason for ${props.user.username}`"
          placeholder="Warning reason"
          maxlength="256"
          required
          class="inline-input"
        />
        <button
          type="submit"
          class="btn btn-outline btn-sm"
          :disabled="warnPending || props.isSelf"
          :title="
            props.isSelf
              ? 'You cannot warn your own account.'
              : `Warn ${props.user.username} from messaging`
          "
        >
          {{ warnPending ? "Warning..." : "Warn" }}
        </button>
        <p v-if="props.isSelf" class="self-hint">
          You cannot issue a messaging moderation warning to your own account.
        </p>
        <ActionMessage
          :state="warnState"
          :pending="warnPending"
          pending-text="Sending warning..."
          success-text="Warning issued."
        />
      </form>

      <form v-if="props.user.moderation?.activeBan" @submit.prevent="onMessagingUnban">
        <button
          type="submit"
          class="btn btn-outline btn-sm"
          :disabled="messagingUnbanPending"
          :title="`Unban ${props.user.username} from messaging`"
        >
          {{ messagingUnbanPending ? "Unbanning..." : "Unban messaging" }}
        </button>
        <ActionMessage
          :state="messagingUnbanState"
          :pending="messagingUnbanPending"
          pending-text="Removing messaging ban..."
          success-text="Messaging ban removed."
        />
      </form>
      <form v-else @submit.prevent="onMessagingBan">
        <select
          v-model="messagingBanDuration"
          name="messagingBanDurationSeconds"
          :aria-label="`Messaging ban duration for ${props.user.username}`"
          class="inline-select"
        >
          <option value="3600">1 hour</option>
          <option value="86400">24 hours</option>
          <option value="604800">7 days</option>
          <option value="2592000">30 days</option>
        </select>
        <input
          v-model="messagingBanReason"
          type="text"
          name="messagingBanReason"
          :aria-label="`Messaging ban reason for ${props.user.username} (optional)`"
          placeholder="Reason (optional)"
          maxlength="256"
          class="inline-input"
        />
        <button
          type="submit"
          class="btn btn-outline btn-sm"
          :disabled="messagingBanPending || props.isSelf"
          :title="
            props.isSelf
              ? 'You cannot ban your own account from messaging.'
              : `Ban ${props.user.username} from messaging`
          "
        >
          {{ messagingBanPending ? "Restricting..." : "Ban from messaging" }}
        </button>
        <p v-if="props.isSelf" class="self-hint">
          You cannot ban your own account from messaging. Another admin must do it if needed.
        </p>
        <ActionMessage
          :state="messagingBanState"
          :pending="messagingBanPending"
          pending-text="Applying messaging ban..."
          success-text="Messaging ban applied."
        />
      </form>
    </div>

    <form @submit.prevent="onCreateLink">
      <button type="submit" class="btn btn-outline btn-sm" :disabled="linkPending">
        {{ linkPending ? "Creating..." : "Verification link" }}
      </button>
      <p v-if="verificationLink" class="verification-link">
        <a :href="verificationLink">Open one-time verification link</a>
      </p>
      <ActionMessage
        :state="linkState"
        :pending="linkPending"
        pending-text="Creating verification link..."
      />
    </form>

    <form @submit.prevent="onRemove">
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="removePending || props.isSelf"
        :title="
          props.isSelf ? 'You cannot remove your own account.' : `Remove ${props.user.username}`
        "
      >
        {{ removePending ? "Removing..." : "Remove" }}
      </button>
      <p v-if="props.isSelf" class="self-hint">
        You cannot remove your own account. Promote another user to admin, then remove this account
        from there.
      </p>
      <ActionMessage
        :state="removeState"
        :pending="removePending"
        pending-text="Removing user..."
        success-text="Done."
      />
    </form>
  </div>
</template>

<style scoped>
.row-actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.row-actions form {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}

.ban-until {
  font-size: var(--text-xs);
  color: var(--color-error);
}

.inline-select,
.inline-input {
  width: auto;
  max-width: 100%;
}

.self-hint {
  font-size: var(--text-xs);
  color: var(--color-muted);
  line-height: 1.4;
}

.moderation-controls {
  border-top: 1px solid var(--color-border);
  padding-top: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.moderation-heading {
  font-size: var(--text-xs);
  font-weight: 600;
}

.moderation-status {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
}

.moderation-muted {
  font-size: var(--text-xs);
  color: var(--color-muted);
}

.verification-link {
  font-size: var(--text-xs);
  word-break: break-all;
}
</style>
