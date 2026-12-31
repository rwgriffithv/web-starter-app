<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import AuthSettingsForm from "../components/AuthSettingsForm.vue";
import { describeAuthError, fetchAuthSettings } from "../api";
import type { AuthSettings } from "../types";

const authSettings = ref<AuthSettings | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

async function load(): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  loading.value = true;
  error.value = null;
  try {
    const result = await fetchAuthSettings(current.signal);
    if (disposed || id !== requestId) return;
    authSettings.value = result;
  } catch (caught) {
    if (disposed || id !== requestId) return;
    authSettings.value = null;
    error.value = describeAuthError(caught, "Auth service unavailable.");
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

function reload(): void {
  void load();
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});
</script>

<template>
  <PageHeader
    title="Auth Settings"
    description="Runtime auth policy (session/token lifetimes, password minimum, clock skew)."
  />
  <p v-if="loading" class="admin-note" role="status">Loading auth settings…</p>
  <template v-else-if="authSettings">
    <p class="admin-note">
      Changes apply immediately to new logins and newly minted tokens. Existing sessions keep their
      absolute expiry, but the new idle lifetime applies on their next touch; existing tokens keep
      their issued expiry.
    </p>
    <AuthSettingsForm :auth-settings="authSettings" @saved="reload" />
  </template>
  <div v-else class="admin-unavailable">
    <p class="admin-note" role="alert">{{ error ?? "Auth service unavailable." }}</p>
    <button type="button" class="btn btn-outline" @click="reload">Retry</button>
  </div>
</template>
