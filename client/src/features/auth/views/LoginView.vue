<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { ApiError, describeAuthError } from "../api";
import { sanitizeRedirect } from "@/lib/redirect";
import { useAuthStore } from "../store";

const auth = useAuthStore();
const router = useRouter();
const route = useRoute();
const username = ref("");
const password = ref("");
const state = ref<ActionState | null>(null);
const pending = ref(false);

function targetFor(serverRedirect: string): string {
  return route.query.redirect !== undefined
    ? sanitizeRedirect(route.query.redirect)
    : sanitizeRedirect(serverRedirect);
}

async function submit(): Promise<void> {
  if (pending.value) return;
  if (!username.value || !password.value) {
    state.value = { success: false, error: "Invalid username or password." };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const serverRedirect = await auth.login(username.value, password.value);
    await router.push(targetFor(serverRedirect));
  } catch (caught) {
    state.value = {
      success: false,
      error:
        caught instanceof ApiError && caught.status === 401
          ? "Invalid username or password."
          : describeAuthError(caught, "Sign-in is unavailable right now. Please try again later."),
    };
  } finally {
    pending.value = false;
  }
}

function onSubmit(): void {
  void submit();
}
</script>

<template>
  <main class="login-page">
    <div class="login-card">
      <h1>Sign In</h1>
      <p>Sign in to your account.</p>
      <p v-if="auth.unavailable" class="login-unavailable" role="status">
        Session checks are temporarily unavailable. Sign-in may not work until the service recovers.
      </p>
      <form @submit.prevent="onSubmit">
        <div class="form-stack">
          <div class="form-field">
            <label for="username">Username</label>
            <input
              id="username"
              v-model="username"
              name="username"
              type="text"
              required
              placeholder="Enter username"
              autocomplete="username"
            />
          </div>
          <div class="form-field">
            <label for="password">Password</label>
            <input
              id="password"
              v-model="password"
              name="password"
              type="password"
              required
              placeholder="Enter password"
              autocomplete="current-password"
            />
          </div>
        </div>
        <div class="form-actions">
          <button type="submit" class="btn btn-primary login-submit" :disabled="pending">
            {{ pending ? "Signing in..." : "Sign In" }}
          </button>
        </div>
        <ActionMessage :state="state" :pending="pending" pending-text="Signing in..." />
      </form>
    </div>
  </main>
</template>

<style scoped>
.login-submit {
  width: 100%;
  justify-content: center;
}

.login-unavailable {
  margin-bottom: var(--space-4);
  padding: var(--space-3);
  border: 1px solid var(--color-warning-border);
  border-radius: var(--radius);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-sm);
}
</style>
