<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { sanitizeRedirect } from "@/lib/redirect";
import { useAuthStore } from "../store";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();
const pending = ref(false);
const attempted = ref(false);

const stillUnavailable = computed(() => attempted.value && auth.unavailable);

async function retry(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  attempted.value = true;
  try {
    await auth.refresh();
    if (!auth.unavailable) {
      await router.replace(sanitizeRedirect(route.query.redirect));
    }
  } finally {
    pending.value = false;
  }
}

function onRetry(): void {
  void retry();
}
</script>

<template>
  <main class="page">
    <div class="container auth-unavailable-container">
      <h1>Session check unavailable</h1>
      <p>
        We could not verify your session right now because the authentication service is
        unavailable. Your signed-in state has not been cleared; retry once the service recovers.
      </p>
      <p v-if="stillUnavailable" class="auth-unavailable-still" role="status">
        Still unavailable. The authentication service did not respond; please try again shortly.
      </p>
      <div class="auth-unavailable-actions">
        <button type="button" class="btn btn-primary" :disabled="pending" @click="onRetry">
          {{ pending ? "Retrying..." : "Retry" }}
        </button>
        <RouterLink to="/">Go to home</RouterLink>
      </div>
    </div>
  </main>
</template>

<style scoped>
.auth-unavailable-container {
  max-width: 36rem;
  padding-top: var(--space-6);
  padding-bottom: var(--space-6);
}

.auth-unavailable-container h1 {
  font-size: var(--text-xl);
  font-weight: 700;
  margin-bottom: var(--space-3);
}

.auth-unavailable-container p {
  margin-bottom: var(--space-4);
  color: var(--color-muted);
}

.auth-unavailable-still {
  padding: var(--space-3);
  border: 1px solid var(--color-warning-border);
  border-radius: var(--radius);
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.auth-unavailable-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4);
}
</style>
