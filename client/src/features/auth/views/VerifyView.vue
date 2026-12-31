<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { confirmVerificationRequest, describeAuthError } from "../api";

const route = useRoute();
const token = computed(() => {
  const raw = route.query.token;
  if (Array.isArray(raw)) return typeof raw[0] === "string" ? raw[0] : "";
  return typeof raw === "string" ? raw : "";
});

const pending = ref(false);
const verifiedUsername = ref<string | null>(null);
const state = ref<ActionState | null>(null);
let generation = 0;
let disposed = false;

watch(token, () => {
  generation += 1;
  verifiedUsername.value = null;
  state.value = null;
  pending.value = false;
});

async function confirm(): Promise<void> {
  if (pending.value || !token.value) return;
  const current = generation + 1;
  generation = current;
  const submittedToken = token.value;
  pending.value = true;
  state.value = null;
  try {
    const result = await confirmVerificationRequest(submittedToken);
    if (disposed || current !== generation || token.value !== submittedToken) return;
    verifiedUsername.value = result.username;
  } catch (caught) {
    if (disposed || current !== generation || token.value !== submittedToken) return;
    state.value = {
      success: false,
      error: describeAuthError(caught, "This link is invalid or has expired."),
    };
  } finally {
    if (!disposed && current === generation) pending.value = false;
  }
}

onBeforeUnmount(() => {
  disposed = true;
  generation += 1;
});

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
          <p class="form-note">
            This one-time link proves you control the account. Confirm to mark it verified.
          </p>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary" :disabled="pending">
              {{ pending ? "Verifying..." : "Verify account" }}
            </button>
          </div>
          <ActionMessage :state="state" :pending="pending" pending-text="Verifying account..." />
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

.verify-missing {
  color: var(--color-muted);
}
</style>
