<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import ActionMessage from "@/components/ui/ActionMessage.vue";
import type { ActionState } from "@/lib/action-state";
import { describeAuthError } from "../api";
import { useAuthStore } from "../store";

const auth = useAuthStore();
const router = useRouter();
const username = ref("");
const password = ref("");
const state = ref<ActionState | null>(null);
const pending = ref(false);

async function submit(): Promise<void> {
  if (pending.value) return;
  if (!username.value || !password.value) {
    state.value = { success: false, error: "Invalid username or password." };
    return;
  }
  pending.value = true;
  state.value = null;
  try {
    const redirect = await auth.login(username.value, password.value);
    await router.push(redirect || "/");
  } catch (caught) {
    state.value = {
      success: false,
      error: describeAuthError(caught, "Sign-in is unavailable right now. Please try again later."),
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
</style>
