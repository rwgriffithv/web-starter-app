<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { confirmAddress, fetchMessageSettings } from "../api";
import { displayError } from "../errors";

const props = defineProps<{ token: string }>();
const router = useRouter();

const pending = ref(false);
const state = ref<ActionState | null>(null);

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
  state.value = null;
  try {
    const result = await confirmAddress(props.token);
    if (result.error) {
      state.value = { success: false, error: result.error };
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
    state.value = {
      success: false,
      error: displayError(
        caught,
        "This verification link is invalid or has expired. Request a new one in message settings.",
      ),
    };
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
    <div class="form-actions">
      <button type="submit" class="btn btn-primary" :disabled="pending">
        {{ pending ? "Confirming..." : "Confirm email address" }}
      </button>
    </div>
    <ActionMessage :state="state" :pending="pending" pending-text="Confirming email address..." />
  </form>
</template>
