<script setup lang="ts">
import { ref } from "vue";
import { ApiError, readSessionProbe } from "../api";

const pending = ref(false);
const message = ref<string | null>(null);

async function probe(): Promise<void> {
  pending.value = true;
  message.value = null;
  try {
    const result = await readSessionProbe();
    if (!result.authenticated) {
      message.value = "Not authenticated.";
    } else {
      message.value = `Authenticated as ${result.username ?? "unknown"}${result.isAdmin ? " (admin)" : ""}.`;
    }
  } catch (error) {
    if (error instanceof ApiError && error.status === 503 && error.code === "auth_unavailable") {
      message.value = "Session service is unavailable. Try again shortly.";
    } else {
      message.value = "Session probe failed.";
    }
  } finally {
    pending.value = false;
  }
}

function onClick(): void {
  void probe();
}
</script>

<template>
  <div class="session-probe">
    <button type="button" class="btn btn-outline" :disabled="pending" @click="onClick">
      {{ pending ? "Checking…" : "Check session" }}
    </button>
    <p v-if="message" class="probe-message">{{ message }}</p>
  </div>
</template>

<style scoped>
.session-probe {
  margin-bottom: 1.5rem;
}

.probe-message {
  font-size: 0.8rem;
  color: var(--color-muted);
  margin-top: 0.5rem;
}
</style>
