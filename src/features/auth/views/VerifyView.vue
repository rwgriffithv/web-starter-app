<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { confirmVerificationRequest, describeAuthError } from "../api";

const route = useRoute();
const token = computed(() => {
  const raw = route.query.token;
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0] : "";
  return typeof raw === "string" ? raw : "";
});

const pending = ref(false);
const verifiedUsername = ref<string | null>(null);
const error = ref<string | null>(null);

watch(token, () => {
  verifiedUsername.value = null;
  error.value = null;
  pending.value = false;
});

async function confirm(): Promise<void> {
  if (pending.value || !token.value) return;
  pending.value = true;
  error.value = null;
  try {
    const result = await confirmVerificationRequest(token.value);
    verifiedUsername.value = result.username;
  } catch (caught) {
    error.value = describeAuthError(caught, "This link is invalid or has expired.");
  } finally {
    pending.value = false;
  }
}

function onSubmit(): void {
  void confirm();
}
</script>

<template>
  <main class="page">
    <div class="container verify-container">
      <h1 class="verify-heading">Verify your account</h1>
      <template v-if="token">
        <p v-if="verifiedUsername !== null">
          Verified <strong>{{ verifiedUsername }}</strong>. You can close this page or
          <RouterLink to="/login">sign in</RouterLink>.
        </p>
        <form v-else @submit.prevent="onSubmit">
          <input type="hidden" name="token" :value="token" />
          <p class="verify-help">
            This one-time link proves you control the account. Confirm to mark it verified.
          </p>
          <button type="submit" class="btn btn-primary" :disabled="pending">
            {{ pending ? "Verifying..." : "Verify account" }}
          </button>
          <p v-if="error" class="verify-error" role="alert">{{ error }}</p>
        </form>
      </template>
      <p v-else class="verify-missing">This link is missing its token.</p>
    </div>
  </main>
</template>

<style scoped>
.verify-container {
  max-width: 32rem;
}

.verify-heading {
  font-size: 1.5rem;
  font-weight: 700;
  margin-bottom: 0.5rem;
}

.verify-help {
  color: var(--color-muted);
  margin-bottom: 1rem;
}

.verify-error {
  color: var(--color-error);
  font-size: 0.8rem;
  margin-top: 0.75rem;
}

.verify-missing {
  color: var(--color-muted);
}
</style>
