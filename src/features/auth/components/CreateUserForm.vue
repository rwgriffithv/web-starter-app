<script setup lang="ts">
import { ref } from "vue";
import { RouterLink } from "vue-router";
import ActionMessage, { type ActionState } from "@/components/ui/ActionMessage.vue";
import { createUser, mapUserActionError } from "../api";
import type { AppRole } from "../types";

const props = defineProps<{ passwordMinLength: number | null }>();
const emit = defineEmits<{ created: [] }>();

const username = ref("");
const name = ref("");
const password = ref("");
const role = ref<AppRole>("guest");
const pending = ref(false);
const state = ref<ActionState | null>(null);

async function submit(): Promise<void> {
  if (pending.value) return;
  pending.value = true;
  state.value = null;
  try {
    await createUser({
      username: username.value.trim(),
      name: name.value.trim(),
      password: password.value,
      role: role.value,
    });
    state.value = { success: true };
    username.value = "";
    name.value = "";
    password.value = "";
    role.value = "guest";
    emit("created");
  } catch (caught) {
    state.value = {
      success: false,
      error: mapUserActionError(caught, "Failed to create the user.", props.passwordMinLength),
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
  <form class="create-user-form" @submit.prevent="onSubmit">
    <h2>Create user</h2>
    <div class="form-group">
      <label for="new-user-username">Username</label>
      <input
        id="new-user-username"
        v-model="username"
        type="text"
        name="username"
        required
        autocomplete="off"
      />
      <p class="field-hint">
        Deleted accounts keep their username reserved. Manage them under
        <RouterLink to="/admin/users/deleted">Deleted accounts</RouterLink>.
      </p>
    </div>
    <div class="form-group">
      <label for="new-user-name">Name</label>
      <input
        id="new-user-name"
        v-model="name"
        type="text"
        name="name"
        required
        autocomplete="off"
      />
    </div>
    <div class="form-group">
      <label for="new-user-password">Password</label>
      <input
        id="new-user-password"
        v-model="password"
        type="password"
        name="password"
        required
        :minlength="props.passwordMinLength ?? undefined"
        autocomplete="new-password"
      />
      <p class="field-hint">
        {{
          props.passwordMinLength === null
            ? "Password must meet the configured minimum length."
            : `Minimum ${props.passwordMinLength} characters.`
        }}
      </p>
    </div>
    <div class="form-group">
      <label for="new-user-role">Role</label>
      <select id="new-user-role" v-model="role" name="role">
        <option value="guest">Guest (default)</option>
        <option value="admin">Admin</option>
      </select>
    </div>
    <button type="submit" class="btn btn-primary" :disabled="pending">Create user</button>
    <ActionMessage :state="state" success-text="Done." />
  </form>
</template>

<style scoped>
.create-user-form {
  margin-bottom: 2rem;
  max-width: 28rem;
}

.create-user-form h2 {
  font-size: 1rem;
  font-weight: 600;
  margin-bottom: 1rem;
}

.create-user-form select {
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  font-size: 0.875rem;
  background: var(--color-surface);
}

.field-hint {
  font-size: 0.75rem;
  color: var(--color-muted);
  margin-top: 0.4rem;
}
</style>
