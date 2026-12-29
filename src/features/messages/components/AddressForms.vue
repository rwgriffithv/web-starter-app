<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { removeAddress, saveAddress } from "../api";
import { displayError } from "../errors";

const props = defineProps<{
  address: string | null;
  verified: boolean;
}>();

const emit = defineEmits<{ updated: [] }>();

const pending = ref<"save" | "remove" | null>(null);
const error = ref<string | null>(null);
const outcome = ref<"sent" | "removed" | null>(null);
const email = ref("");

watch(
  () => props.address,
  (next) => {
    if (next === null) email.value = "";
  },
);

const statusText = computed(() => {
  if (pending.value === "save") return "Saving address...";
  if (pending.value === "remove") return "Removing address...";
  if (error.value !== null) return error.value;
  if (outcome.value === "removed") return "Notification address removed.";
  if (outcome.value === "sent") return "Verification email sent.";
  return "";
});

async function save(address: string): Promise<void> {
  if (pending.value !== null) return;
  pending.value = "save";
  error.value = null;
  outcome.value = null;
  try {
    const result = await saveAddress(address);
    if (result.error) {
      error.value = result.error;
      return;
    }
    outcome.value = "sent";
    emit("updated");
  } catch (caught) {
    error.value = displayError(caught);
  } finally {
    pending.value = null;
  }
}

async function resend(): Promise<void> {
  if (props.address === null) return;
  await save(props.address);
}

async function remove(): Promise<void> {
  if (pending.value !== null) return;
  if (!window.confirm("Remove your notification email address?")) return;
  pending.value = "remove";
  error.value = null;
  outcome.value = null;
  try {
    const result = await removeAddress();
    if (result.error) {
      error.value = result.error;
      return;
    }
    outcome.value = "removed";
    emit("updated");
  } catch (caught) {
    error.value = displayError(caught);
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
      <div class="form-group">
        <label for="notification-email">Notification email address</label>
        <input
          id="notification-email"
          v-model="email"
          name="address"
          type="email"
          autocomplete="email"
        />
      </div>
      <button type="submit" class="btn btn-primary" :disabled="pending === 'save'">
        {{ pending === "save" ? "Saving..." : "Save notification address" }}
      </button>
    </form>
    <form v-else-if="!verified" class="message-inline-form" @submit.prevent="resend">
      <button type="submit" class="btn btn-outline" :disabled="pending === 'save'">
        {{ pending === "save" ? "Sending..." : "Resend verification email" }}
      </button>
    </form>

    <form v-if="address !== null" class="message-inline-form" @submit.prevent="remove">
      <button type="submit" class="btn btn-outline" :disabled="pending === 'remove'">
        {{ pending === "remove" ? "Removing..." : "Remove notification address" }}
      </button>
    </form>

    <p class="message-help">
      Notification emails are metadata-only and are sent only when your address is verified and your
      notification preferences and mute lists allow that category and sender.
    </p>
    <p class="message-status" aria-live="polite">{{ statusText }}</p>
  </section>
</template>
