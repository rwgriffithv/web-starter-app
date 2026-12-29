<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import AuthSettingsForm from "../components/AuthSettingsForm.vue";
import { fetchAuthSettings } from "../api";
import type { AuthSettings } from "../types";

const authSettings = ref<AuthSettings | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;

async function load(): Promise<void> {
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  error.value = null;
  try {
    authSettings.value = await fetchAuthSettings(controller.signal);
  } catch {
    authSettings.value = null;
    error.value = "Auth service unavailable.";
  } finally {
    loading.value = false;
  }
}

function reload(): void {
  void load();
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});
</script>

<template>
  <PageHeader
    title="Auth Settings"
    description="Runtime auth policy (session/token lifetimes, password minimum, clock skew)."
  />
  <p v-if="loading" class="admin-note">Loading auth settings…</p>
  <template v-else-if="authSettings">
    <p class="admin-note">
      Changes apply immediately to new logins and newly minted tokens. Existing sessions keep their
      absolute expiry, but the new idle lifetime applies on their next touch; existing tokens keep
      their issued expiry.
    </p>
    <AuthSettingsForm :auth-settings="authSettings" @saved="reload" />
  </template>
  <div v-else class="admin-unavailable">
    <p class="admin-note">{{ error ?? "Auth service unavailable." }}</p>
    <button type="button" class="btn btn-outline" @click="reload">Retry</button>
  </div>
</template>

<style scoped>
.admin-note {
  font-size: 0.85rem;
  color: var(--color-muted);
  margin-bottom: 1rem;
}

.admin-unavailable {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
}
</style>
