<script setup lang="ts">
import { ref } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import {
  banAdminModerationUser,
  unbanAdminModerationUser,
  warnAdminModerationUser,
} from "../admin-api";
import { UNRECOGNIZED_MESSAGE, formatUtcTimestamp, type ModerationAdminBan } from "../admin-types";

const props = withDefaults(
  defineProps<{
    sub: string;
    username: string;
    activeBan: ModerationAdminBan | null;
    unacknowledgedWarnings: number;
    totalWarnings: number;
    isSelf: boolean;
    confirm?: (message: string) => boolean;
  }>(),
  {
    confirm: (message: string) => window.confirm(message),
  },
);
const emit = defineEmits<{ changed: [] }>();

const warningReason = ref("");
const warningState = ref<ActionState | null>(null);
const warningPending = ref(false);

async function submitWarning(): Promise<void> {
  if (warningPending.value || props.isSelf) return;
  if (!props.confirm(`Send a messaging moderation warning to "${props.username}"?`)) return;
  warningPending.value = true;
  warningState.value = null;
  try {
    const result = await warnAdminModerationUser({
      sub: props.sub,
      warningReason: warningReason.value,
    });
    warningState.value = result;
    if (result.success) {
      warningReason.value = "";
      emit("changed");
    }
  } catch {
    warningState.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    warningPending.value = false;
  }
}

const banDuration = ref("86400");
const banReason = ref("");
const banState = ref<ActionState | null>(null);
const banPending = ref(false);

function onBanDuration(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) banDuration.value = target.value;
}

function onBanReason(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) banReason.value = target.value;
}

async function submitBan(): Promise<void> {
  if (banPending.value || props.isSelf) return;
  if (
    !props.confirm(
      `Ban "${props.username}" from messaging? They can still sign in and read messages, but cannot send or change conversations until the ban ends. This does not ban their account.`,
    )
  ) {
    return;
  }
  banPending.value = true;
  banState.value = null;
  try {
    const result = await banAdminModerationUser({
      sub: props.sub,
      messagingBanDurationSeconds: banDuration.value,
      messagingBanReason: banReason.value,
    });
    banState.value = result;
    if (result.success) emit("changed");
  } catch {
    banState.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    banPending.value = false;
  }
}

const unbanState = ref<ActionState | null>(null);
const unbanPending = ref(false);

async function submitUnban(): Promise<void> {
  if (unbanPending.value) return;
  if (!props.confirm(`Remove the messaging ban for "${props.username}"?`)) return;
  unbanPending.value = true;
  unbanState.value = null;
  try {
    const result = await unbanAdminModerationUser({ sub: props.sub });
    unbanState.value = result;
    if (result.success) emit("changed");
  } catch {
    unbanState.value = { success: false, error: UNRECOGNIZED_MESSAGE };
  } finally {
    unbanPending.value = false;
  }
}
</script>

<template>
  <div class="message-moderation-controls">
    <div class="moderation-controls-title">Messaging moderation (web app remains available)</div>
    <div class="moderation-summary">
      <span
        v-if="activeBan"
        class="badge badge-warning"
        :title="activeBan.reason ? `Reason: ${activeBan.reason}` : undefined"
      >
        Messaging banned until {{ formatUtcTimestamp(activeBan.bannedUntil) }}
      </span>
      <span v-else class="moderation-muted">No active messaging ban</span>
      <span v-if="totalWarnings > 0" class="moderation-muted">
        {{ unacknowledgedWarnings }} unacknowledged / {{ totalWarnings }} warning{{
          totalWarnings === 1 ? "" : "s"
        }}
      </span>
    </div>

    <form class="moderation-inline-form" @submit.prevent="submitWarning">
      <input type="hidden" name="sub" :value="sub" />
      <input
        v-model="warningReason"
        type="text"
        name="warningReason"
        :aria-label="`Warning reason for ${username}`"
        placeholder="Warning reason"
        maxlength="256"
        required
        class="moderation-inline-input"
      />
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="warningPending || isSelf"
        :title="isSelf ? 'You cannot warn your own account.' : `Warn ${username} from messaging`"
      >
        {{ warningPending ? "Warning..." : "Warn" }}
      </button>
      <p v-if="isSelf" class="form-hint moderation-hint">
        You cannot issue a messaging moderation warning to your own account.
      </p>
      <div class="moderation-feedback">
        <ActionMessage
          :state="warningState"
          :pending="warningPending"
          pending-text="Sending warning..."
          success-text="Warning issued."
        />
      </div>
    </form>

    <form v-if="activeBan" class="moderation-inline-form" @submit.prevent="submitUnban">
      <input type="hidden" name="sub" :value="sub" />
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="unbanPending"
        :title="`Unban ${username} from messaging`"
      >
        {{ unbanPending ? "Unbanning..." : "Unban messaging" }}
      </button>
      <div class="moderation-feedback">
        <ActionMessage
          :state="unbanState"
          :pending="unbanPending"
          pending-text="Removing messaging ban..."
          success-text="Messaging ban removed."
        />
      </div>
    </form>
    <form v-else class="moderation-inline-form" @submit.prevent="submitBan">
      <input type="hidden" name="sub" :value="sub" />
      <select
        :value="banDuration"
        name="messagingBanDurationSeconds"
        :aria-label="`Messaging ban duration for ${username}`"
        class="moderation-inline-select"
        @change="onBanDuration"
      >
        <option value="3600">1 hour</option>
        <option value="86400">24 hours</option>
        <option value="604800">7 days</option>
        <option value="2592000">30 days</option>
      </select>
      <input
        :value="banReason"
        type="text"
        name="messagingBanReason"
        :aria-label="`Messaging ban reason for ${username} (optional)`"
        placeholder="Reason (optional)"
        maxlength="256"
        class="moderation-inline-input"
        @input="onBanReason"
      />
      <button
        type="submit"
        class="btn btn-outline btn-sm"
        :disabled="banPending || isSelf"
        :title="
          isSelf
            ? 'You cannot ban your own account from messaging.'
            : `Ban ${username} from messaging`
        "
      >
        {{ banPending ? "Restricting..." : "Ban from messaging" }}
      </button>
      <p v-if="isSelf" class="form-hint moderation-hint">
        You cannot ban your own account from messaging. Another admin must do it if needed.
      </p>
      <div class="moderation-feedback">
        <ActionMessage
          :state="banState"
          :pending="banPending"
          pending-text="Applying messaging ban..."
          success-text="Messaging ban applied."
        />
      </div>
    </form>
  </div>
</template>

<style scoped>
.message-moderation-controls {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}
.moderation-controls-title {
  font-size: var(--text-xs);
  font-weight: 600;
}
.moderation-summary {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  align-items: center;
}
.moderation-muted {
  font-size: var(--text-xs);
  color: var(--color-muted);
}
.moderation-inline-form {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
  align-items: center;
}
.moderation-inline-input {
  flex: 1 1 12rem;
  width: auto;
  max-width: 18rem;
}
.moderation-inline-select {
  width: auto;
}
.moderation-hint {
  flex-basis: 100%;
  margin-top: 0;
}

.moderation-feedback {
  flex-basis: 100%;
}
</style>
