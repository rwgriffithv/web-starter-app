<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useAuthStore } from "@/features/auth/store";
import { fetchMessageSettings } from "../api";
import AddressForms from "../components/AddressForms.vue";
import CryptoSettings from "../components/CryptoSettings.vue";
import DisplayNameForm from "../components/DisplayNameForm.vue";
import MessageNav from "../components/MessageNav.vue";
import PreferencesForms from "../components/PreferencesForms.vue";
import { isAbortError, messageActionErrorMessage } from "../errors";
import { useMessagesLayoutState } from "../layout";
import type { MessageSettingsData } from "../types";

const auth = useAuthStore();
const layout = useMessagesLayoutState();
const route = useRoute();

const data = shallowRef<MessageSettingsData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const displayName = ref("");
let controller: AbortController | null = null;

const configured = computed(() => layout.configured.value && data.value?.configured !== false);
const verifiedNotice = computed(() => route.query.verified === "1");
const addressState = computed(() => data.value?.address ?? null);
const preferencesModel = computed(() => {
  const prefs = data.value?.preferences;
  if (!prefs) return null;
  return { direct: prefs.direct, group: prefs.group, thread: prefs.thread };
});
const muted = computed(
  () =>
    data.value?.muted ?? {
      direct: [],
      group: [],
      thread: [],
    },
);
const candidates = computed(
  () =>
    data.value?.candidates ?? {
      direct: [],
      group: [],
      thread: [],
    },
);

watch(
  () => auth.user?.name,
  (name) => {
    if (name !== undefined) displayName.value = name;
  },
  { immediate: true },
);

function onDisplayNameSaved(name: string): void {
  displayName.value = name;
}

async function load(showLoading = true): Promise<void> {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  error.value = null;
  if (!auth.user) {
    data.value = null;
    loading.value = false;
    return;
  }
  if (showLoading) loading.value = true;
  try {
    const result = await fetchMessageSettings(current.signal);
    if (current.signal.aborted) return;
    data.value = result;
  } catch (caught) {
    if (current.signal.aborted || isAbortError(caught)) return;
    error.value = messageActionErrorMessage(caught);
    data.value = null;
  } finally {
    if (controller === current) {
      loading.value = false;
      controller = null;
    }
  }
}

watch(
  () => auth.user?.sub ?? null,
  () => {
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  controller?.abort();
  controller = null;
});
</script>

<template>
  <main class="page">
    <div class="container message-container">
      <h1>Message settings</h1>
      <template v-if="!auth.user">
        <p>Sign in to manage your message settings.</p>
        <RouterLink to="/login" class="btn btn-primary">Sign in</RouterLink>
      </template>
      <template v-else>
        <MessageNav back />
        <p v-if="verifiedNotice" class="message-notice" role="status">Email address verified.</p>
        <template v-if="!configured">
          <p>Message settings are not configured for this deployment.</p>
          <section class="message-section" aria-labelledby="display-name-heading">
            <h2 id="display-name-heading">Display name</h2>
            <p>Current display name: <strong>{{ displayName }}</strong></p>
            <DisplayNameForm :current-name="displayName" @saved="onDisplayNameSaved" />
          </section>
        </template>
        <p v-else-if="loading" class="message-loading" role="status">Loading message settings…</p>
        <template v-else-if="error">
          <p>Message settings are unavailable right now.</p>
          <RouterLink to="/messages/settings">Reload</RouterLink>
        </template>
        <template v-else-if="data">
          <section class="message-section" aria-labelledby="display-name-heading">
            <h2 id="display-name-heading">Display name</h2>
            <p>Current display name: <strong>{{ displayName }}</strong></p>
            <DisplayNameForm :current-name="displayName" @saved="onDisplayNameSaved" />
          </section>

          <section
            v-if="addressState === null"
            class="message-section"
            aria-labelledby="address-heading"
          >
            <h2 id="address-heading">Notification email address</h2>
            <p>Notification settings are unavailable right now.</p>
            <RouterLink to="/messages/settings">Reload</RouterLink>
          </section>
          <AddressForms
            v-else
            :address="addressState.address"
            :verified="addressState.verified"
            @updated="load(false)"
          />

          <section
            v-if="preferencesModel === null"
            class="message-section"
            aria-labelledby="notification-preferences-heading"
          >
            <h2 id="notification-preferences-heading">Email notifications</h2>
            <p>Notification preferences are unavailable right now.</p>
            <RouterLink to="/messages/settings">Reload</RouterLink>
          </section>
          <PreferencesForms
            v-else
            :preferences="preferencesModel"
            :muted="muted"
            :candidates="candidates"
            @updated="load(false)"
          />

          <CryptoSettings
            :viewer-auth-sub="auth.user.sub"
            :ready="data.cryptoReady"
            :identity="data.identity"
            @updated="load(false)"
          />
        </template>
      </template>
    </div>
  </main>
</template>
