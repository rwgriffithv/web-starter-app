<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { confirmAddress, fetchMessageSettings } from "../api";
import { displayError } from "../errors";

const props = defineProps<{ token: string }>();
const router = useRouter();

const pending = ref(false);
const error = ref<string | null>(null);

const statusText = computed(() => {
  if (pending.value) return "Confirming email address...";
  return error.value ?? "";
});

function isInvalidVerification(caught: unknown): boolean {
  if (typeof caught !== "object" || caught === null) return false;
  const code =
    "code" in caught && typeof (caught as { code?: unknown }).code === "string"
      ? (caught as { code: string }).code
      : "";
  return code === "invalid_verification" || code === "timeout";
}

async function handleSubmit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  try {
    const result = await confirmAddress(props.token);
    if (result.error) {
      error.value = result.error;
      return;
    }
    await router.push("/messages/settings?verified=1");
  } catch (caught) {
    if (isInvalidVerification(caught)) {
      try {
        const settings = await fetchMessageSettings();
        if (settings.address?.verified === true) {
          await router.push("/messages/settings?verified=1");
          return;
        }
      } catch {
        // Fall through to the invalid verification message.
      }
    }
    error.value = displayError(
      caught,
      "This verification link is invalid or has expired. Request a new one in message settings.",
    );
  } finally {
    pending.value = false;
  }
}

onMounted(() => {
  let meta = document.querySelector('meta[name="referrer"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute("name", "referrer");
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", "no-referrer");
});
</script>

<template>
  <form class="message-form" @submit.prevent="handleSubmit">
    <input type="hidden" name="token" :value="token" readonly />
    <button type="submit" class="btn btn-primary" :disabled="pending">
      {{ pending ? "Confirming..." : "Confirm email address" }}
    </button>
    <p class="message-status" aria-live="polite">{{ statusText }}</p>
  </form>
</template>
