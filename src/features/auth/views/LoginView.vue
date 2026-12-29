<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { describeAuthError } from "../api";
import { useAuthStore } from "../store";

const auth = useAuthStore();
const router = useRouter();
const username = ref("");
const password = ref("");
const error = ref<string | null>(null);
const pending = ref(false);

async function submit(): Promise<void> {
  if (pending.value) return;
  if (!username.value || !password.value) {
    error.value = "Invalid username or password.";
    return;
  }
  pending.value = true;
  error.value = null;
  try {
    const redirect = await auth.login(username.value, password.value);
    await router.push(redirect || "/");
  } catch (caught) {
    error.value = describeAuthError(
      caught,
      "Sign-in is unavailable right now. Please try again later.",
    );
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
        <div class="form-group">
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
        <div class="form-group">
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
        <p v-if="error" class="login-error" role="alert">{{ error }}</p>
        <button type="submit" class="btn btn-primary login-submit" :disabled="pending">
          Sign In
        </button>
      </form>
    </div>
  </main>
</template>

<style scoped>
.login-error {
  color: var(--color-error);
  font-size: 0.8rem;
  margin-bottom: 0.75rem;
}

.login-submit {
  width: 100%;
  justify-content: center;
}
</style>
