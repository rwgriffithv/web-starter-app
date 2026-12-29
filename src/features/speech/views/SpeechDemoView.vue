<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";
import { useAuthStore } from "@/features/auth/store";
import SpeechDemo from "../components/SpeechDemo.vue";
import { fetchSpeechSiteData } from "../api";
import type { SpeechSiteData } from "../types";

const auth = useAuthStore();
const isDevelopment = Boolean(import.meta.env.DEV);
const data = ref<SpeechSiteData | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let requestSequence = 0;

async function loadSpeech(): Promise<void> {
  const sequence = ++requestSequence;
  controller?.abort();
  controller = new AbortController();
  loading.value = true;
  error.value = null;
  data.value = null;
  try {
    const result = await fetchSpeechSiteData(controller.signal);
    if (sequence !== requestSequence) return;
    data.value = result;
  } catch (caught) {
    if (sequence !== requestSequence) return;
    if (caught instanceof DOMException && caught.name === "AbortError") return;
    error.value = "Speech demo settings could not be loaded.";
  } finally {
    if (sequence === requestSequence) loading.value = false;
  }
}

function clearSpeech(): void {
  requestSequence += 1;
  controller?.abort();
  controller = null;
  data.value = null;
  loading.value = false;
  error.value = null;
}

watch(
  () => [auth.loaded, auth.user?.sub ?? null] as const,
  ([loaded, sub]) => {
    if (!loaded) return;
    if (sub === null) {
      clearSpeech();
      return;
    }
    void loadSpeech();
  },
  { immediate: true },
);

onMounted(() => {
  if (!auth.loaded) void auth.ensureLoaded();
});

onBeforeUnmount(() => {
  requestSequence += 1;
  controller?.abort();
  controller = null;
});
</script>

<template>
  <main class="page">
    <div class="container speech-page">
      <p class="back-link">
        <RouterLink to="/features">← Back to features</RouterLink>
      </p>

      <template v-if="!auth.loaded">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p class="muted-note">Loading…</p>
      </template>

      <template v-else-if="!auth.isSignedIn">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p class="muted-note">
          Sign in to try speech. <RouterLink to="/login">Sign in</RouterLink>.
        </p>
      </template>

      <template v-else-if="loading">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p class="muted-note">Loading speech configuration…</p>
      </template>

      <template v-else-if="error">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p class="error-note" role="alert">{{ error }}</p>
        <button type="button" class="btn btn-outline" @click="loadSpeech">Retry</button>
      </template>

      <template v-else-if="data && !data.configured">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and voice interrupt."
        />
        <p class="muted-note">Speech is not configured for this deployment.</p>
      </template>

      <template v-else-if="data">
        <PageHeader
          title="Speech demo"
          description="Dictation, phrase detection, text to speech, and ASR-only voice interrupt. Audio and text are not stored by this app."
        />
        <SpeechDemo
          :active-profile="data.activeProfile.id"
          :active-profile-raw="data.activeProfile.raw"
          :phrase-profiles="data.phraseProfiles"
          :is-development="isDevelopment"
        />
      </template>
    </div>
  </main>
</template>

<style scoped>
.speech-page {
  padding-top: 2rem;
  padding-bottom: 4rem;
}

.back-link {
  margin-bottom: 1rem;
  font-size: 0.85rem;
}

.muted-note {
  color: var(--color-muted);
}

.error-note {
  color: var(--color-error);
  margin-bottom: 1rem;
}
</style>
