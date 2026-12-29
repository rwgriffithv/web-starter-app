<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { removeAddress, saveAddress } from "../api";
import { displayError } from "../errors";

const props = defineProps<{
  address: string | null;
  verified: boolean;
}>();

const emit = defineEmits<{ updated: [] }>();

type AddressAction = "save" | "resend" | "remove";

const pending = ref<AddressAction | null>(null);
const state = ref<ActionState | null>(null);
const successText = ref("");
const email = ref("");

watch(
  () => props.address,
  (next) => {
    if (next === null) email.value = "";
  },
);

const PENDING_TEXT: Record<AddressAction, string> = {
  save: "Saving address...",
  resend: "Sending verification email...",
  remove: "Removing address...",
};

const pendingText = computed(() => (pending.value === null ? "" : PENDING_TEXT[pending.value]));

async function submitAddress(action: "save" | "resend", address: string): Promise<void> {
  if (pending.value !== null) return;
  pending.value = action;
  state.value = null;
  successText.value = "";
  try {
    const result = await saveAddress(address);
    if (result.error) {
      state.value = { success: false, error: result.error };
      return;
    }
    successText.value = "Verification email sent.";
    state.value = { success: true };
    emit("updated");
  } catch (caught) {
    state.value = { success: false, error: displayError(caught) };
  } finally {
    pending.value = null;
  }
}

async function save(address: string): Promise<void> {
  await submitAddress("save", address);
}

async function resend(): Promise<void> {
  if (props.address === null) return;
  await submitAddress("resend", props.address);
}

async function remove(): Promise<void> {
  if (pending.value !== null) return;
  if (!window.confirm("Remove your notification email address?")) return;
  pending.value = "remove";
  state.value = null;
  successText.value = "";
  try {
    const result = await removeAddress();
    if (result.error) {
      state.value = { success: false, error: result.error };
      return;
    }
    successText.value = "Notification address removed.";
    state.value = { success: true };
    emit("updated");
  } catch (caught) {
    state.value = { success: false, error: displayError(caught) };
  } finally {
    pending.value = null;
  }
}
</script>

<template>
  <section class="message-section" aria-labelledby="address-heading">
    <h2 id="address-heading">Notification email address</h2>
    <p v-if="address === null">No notification email address saved.</p>
    <p v-else class="message-meta">
      <span class="message-sender">{{ address }}</span>
      <span v-if="verified" class="badge badge-verified">Verified</span>
      <span v-else class="badge badge-guest">Not verified</span>
    </p>

    <form v-if="address === null" class="message-form" @submit.prevent="save(email)">
      <div class="form-field">
        <label for="notification-email">Notification email address</label>
        <input
          id="notification-email"
          v-model="email"
          name="address"
          type="email"
          autocomplete="email"
          :disabled="pending !== null"
        />
      </div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" :disabled="pending !== null">
          {{ pending === "save" ? "Saving..." : "Save notification address" }}
        </button>
      </div>
    </form>
    <form v-else-if="!verified" class="message-inline-form" @submit.prevent="resend">
      <button type="submit" class="btn btn-outline" :disabled="pending !== null">
        {{ pending === "resend" ? "Sending..." : "Resend verification email" }}
      </button>
    </form>

    <form v-if="address !== null" class="message-inline-form" @submit.prevent="remove">
      <button type="submit" class="btn btn-outline" :disabled="pending !== null">
        {{ pending === "remove" ? "Removing..." : "Remove notification address" }}
      </button>
    </form>

    <p class="message-help">
      Notification emails are metadata-only and are sent only when your address is verified and your
      notification preferences and mute lists allow that category and sender.
    </p>
    <ActionMessage
      :state="state"
      :pending="pending !== null"
      :pending-text="pendingText"
      :success-text="successText"
    />
  </section>
</template>
