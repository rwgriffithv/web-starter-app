<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import ActiveProfileForm from "../components/ActiveProfileForm.vue";
import PhraseProfileEditor from "../components/PhraseProfileEditor.vue";
import SpeechSettingsForm from "../components/SpeechSettingsForm.vue";
import { fetchAdminSpeech } from "../api";
import type { ActiveInterruptProfile, AdminSpeechData, SpeechPhraseProfile } from "../types";

const data = ref<AdminSpeechData | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
let controller: AbortController | null = null;
let disposed = false;
let requestId = 0;

function activeProfileMessage(
  active: ActiveInterruptProfile,
  profiles: SpeechPhraseProfile[] | null,
  available: boolean,
): string {
  if (!available) {
    return "Active profile status unavailable: the app database could not be read.";
  }
  if (active.raw === null) {
    return "No active interrupt profile is selected. New sessions omit interrupt.";
  }
  if (active.id === null) {
    return "The stored active interrupt profile ID is invalid. New sessions omit interrupt; select a profile below or None.";
  }
  if (profiles === null) {
    return `Active interrupt profile "${active.id}" is selected, but its status is unknown because the profile list could not be read.`;
  }
  const profile = profiles.find((item) => item.id === active.id);
  if (!profile) {
    return `Active interrupt profile "${active.id}" is missing. New sessions omit interrupt; dictation, TTS, and requested phrase detection continue. Select another profile or None.`;
  }
  if (!profile.enabled) {
    return `Active interrupt profile "${active.id}" is disabled. New sessions omit interrupt; dictation, TTS, and requested phrase detection continue. Select another profile or None.`;
  }
  return `Active interrupt profile "${active.id}" is enabled. New sessions use it for interrupt only.`;
}

async function load(silent = false): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  if (!silent) loading.value = true;
  error.value = null;
  try {
    const result = await fetchAdminSpeech(current.signal);
    if (disposed || id !== requestId) return;
    data.value = result;
  } catch {
    if (disposed || id !== requestId) return;
    if (!silent) data.value = null;
    error.value = "Speech management is unavailable. Check that the speech service is healthy.";
  } finally {
    if (!disposed && id === requestId) loading.value = false;
  }
}

function reload(): void {
  void load();
}

function reloadSilent(): void {
  void load(true);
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
    title="Speech"
    description="Live speech settings, interrupt selection, and phrase profiles."
  />
  <p v-if="loading" class="admin-note">Loading speech settings…</p>
  <div v-else-if="error && !data" class="admin-unavailable">
    <p class="admin-note">{{ error }}</p>
    <button type="button" class="btn btn-outline" @click="reload">Retry</button>
  </div>
  <template v-else-if="data">
    <p v-if="!data.managementConfigured" class="admin-note">
      Speech management is not configured. Set <code>SPEECH_SERVICE_URL</code> and
      <code>SPEECH_API_TOKEN</code> on the app service.
    </p>
    <div v-else class="speech-admin">
      <p class="admin-note">
        Management calls run on the server. The browser never receives the management token or raw
        management responses.
      </p>
      <p v-if="error" class="admin-note" role="status">{{ error }}</p>

      <section class="speech-section">
        <h2>Active profile</h2>
        <p class="section-note">
          This selector applies to interrupt only. Phrase-detection profiles are requested by each
          feature/page through the capability endpoint and are not globally selected.
        </p>
        <p class="status-box">
          {{ activeProfileMessage(data.active, data.profiles, data.activeAvailable) }}
        </p>
        <div v-if="data.activeAvailable && data.profiles !== null" class="active-form-wrap">
          <ActiveProfileForm
            :active="data.active"
            :profiles="data.profiles"
            @saved="reloadSilent"
          />
        </div>
        <p v-else class="section-note">
          {{
            data.activeAvailable
              ? "Active profile selection is unavailable because the profile list could not be read."
              : "Active profile selection is unavailable because the app database could not be read."
          }}
        </p>
      </section>

      <section class="speech-section">
        <h2>Settings</h2>
        <SpeechSettingsForm v-if="data.settings" :settings="data.settings" @saved="reloadSilent" />
        <p v-else class="section-note">
          Settings are unavailable. Check that the speech service is healthy and the management
          token is valid.
        </p>
      </section>

      <section class="speech-section">
        <h2>Phrase profiles</h2>
        <p class="section-note">
          Each row is one phrase. Multi-word phrases match as a consecutive whole-word sequence.
          Detection is OR; the first configured match wins, so put longer or more specific phrases
          first. Phrase profiles do not enable voice interrupt; select the active interrupt profile
          in the section above. The service owns the phrase grammar and normalizes hyphens to
          spaces. Disabled profiles may be saved as drafts; enabling validates on the next write.
          Phrase edits apply to new sessions; existing sessions keep their pinned profile snapshots.
          Saves are last-write-wins; reload before saving if another admin may have changed the same
          profile.
        </p>
        <p v-if="data.profiles === null" class="section-note">
          Phrase profiles are unavailable. Check that the speech service is healthy.
        </p>
        <p v-else-if="data.profiles.length === 0" class="section-note">
          No phrase profiles exist yet.
        </p>
        <PhraseProfileEditor
          v-for="profile in data.profiles ?? []"
          :key="`${profile.id}:${profile.label}:${profile.enabled}:${profile.phrases.join('\u0000')}`"
          :profile="profile"
          :active-id="data.activeAvailable ? data.active.id : null"
          @saved="reloadSilent"
          @deleted="reloadSilent"
        />

        <h3>New profile</h3>
        <PhraseProfileEditor @saved="reloadSilent" @deleted="reloadSilent" />
      </section>

      <p class="footer-note">
        Settings and profile writes are last-write-wins. A write that times out may still have been
        applied; refresh before retrying.
      </p>
    </div>
  </template>
</template>

<style scoped>
.speech-admin {
  max-width: 56rem;
}

.speech-section {
  margin-top: var(--space-5);
}

.speech-section h2 {
  margin-bottom: var(--space-1);
  font-size: var(--text-base);
  font-weight: 600;
}

.speech-section h3 {
  margin: var(--space-4) 0 var(--space-1);
  font-size: var(--text-sm);
  font-weight: 600;
}

.section-note {
  margin-bottom: var(--space-2);
  color: var(--color-muted);
  font-size: var(--text-sm);
  line-height: 1.5;
}

.status-box {
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  font-size: var(--text-sm);
}

.active-form-wrap {
  margin-top: var(--space-3);
}

.footer-note {
  margin-top: var(--space-5);
  color: var(--color-muted);
  font-size: var(--text-xs);
  line-height: 1.5;
}
</style>
