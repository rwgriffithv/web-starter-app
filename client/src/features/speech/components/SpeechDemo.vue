<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { appendDictation, DEMO_DICTATION_MAX_CHARS, normalizeTtsText } from "@/lib/speech-format";
import type {
  SpeechController,
  SpeechControllerOptions,
  SpeechControllerStatus,
  SpeechNotice,
  SpeechPhraseEvent,
} from "@/types/speech-client";
import { loadSpeechClientScript, SPEECH_CLIENT_SRC } from "../speech-script";
import type { SpeechPhraseProfileOption } from "../types";

const props = defineProps<{
  activeProfile: string | null;
  /** The stored selection before validation, to distinguish absent from invalid. */
  activeProfileRaw: string | null;
  /** Server-side enabled profiles exposed to the browser as IDs and labels only. */
  phraseProfiles: SpeechPhraseProfileOption[];
  isDevelopment: boolean;
}>();

const NOTICE_LIMIT = 5;
const TTS_MAX_CHARS = 1000;

type ScriptState = "loading" | "ready" | "error";

const scriptState = ref<ScriptState>("loading");
const status = ref<SpeechControllerStatus | null>(null);
const busy = ref(false);
const startError = ref<string | null>(null);
const partial = ref("");
const dictation = ref("");
const dictationNotice = ref<string | null>(null);
const ttsText = ref("");
const speakError = ref<string | null>(null);
const notices = ref<SpeechNotice[]>([]);
const phrase = ref<string | null>(null);
const phrasesProfile = ref<string | null>(null);
const phrasesPhrase = ref<string | null>(null);

let controllerRef: SpeechController | null = null;
let disposed = false;
let speakPoll: number | null = null;

function speechErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = error.code;
  return typeof code === "string" ? code : null;
}

function isExpectedSpeakAbort(error: unknown): boolean {
  const code = speechErrorCode(error);
  return code === "aborted" || code === "interrupted";
}

function speakErrorMessage(error: unknown): string {
  switch (speechErrorCode(error)) {
    case "invalid_text":
      return "Text to speech rejected the text. Remove unsupported characters.";
    case "too_large":
      return "Text is too long for the deployment's TTS limit.";
    case "tts_busy":
      return "Text to speech is busy. Try again.";
    case "tts_request_limit":
      return "Text to speech rate limit reached. Try again shortly.";
    default:
      return "Text to speech failed.";
  }
}

function addNotice(notice: SpeechNotice): void {
  notices.value = [...notices.value, notice].slice(-NOTICE_LIMIT);
}

function appendFinal(text: string): void {
  const result = appendDictation(dictation.value, text, DEMO_DICTATION_MAX_CHARS);
  if (result.overflow) {
    dictationNotice.value = "Dictation limit reached; this segment was not appended.";
  } else if (!result.appended) {
    dictationNotice.value = "No dictation text to append.";
  } else {
    dictationNotice.value = null;
    dictation.value = result.text;
  }
  status.value = controllerRef?.status() ?? null;
}

function handlePhrase(event: SpeechPhraseEvent): void {
  phrase.value = `Heard "${event.phrase}" (${event.profile}).`;
  status.value = controllerRef?.status() ?? null;
}

function handlePhrasesPhrase(event: SpeechPhraseEvent): void {
  phrasesPhrase.value = `Matched "${event.phrase}" (${event.profile}).`;
  status.value = controllerRef?.status() ?? null;
}

function changePhrasesProfile(value: string): void {
  const next = value === "" ? null : value;
  if (next === phrasesProfile.value) return;
  const controller = controllerRef;
  if (controller) {
    controller.stop();
    status.value = controller.status();
    controllerRef = null;
  }
  phrasesProfile.value = next;
  phrasesPhrase.value = null;
  partial.value = "";
  startError.value = null;
}

function onProfileChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) changePhrasesProfile(target.value);
}

function createController(): SpeechController | null {
  const api = window.SpeechClient;
  if (!api) return null;
  const options: SpeechControllerOptions = {
    capabilityUrl: "/api/speech/capability",
    onNotice: addNotice,
    stt: {
      enabled: true,
      onPartial: (text) => {
        partial.value = text;
      },
      onFinal: appendFinal,
    },
    ...(phrasesProfile.value === null
      ? {}
      : {
          phrases: {
            enabled: true,
            profile: phrasesProfile.value,
            onPhrase: handlePhrasesPhrase,
          },
        }),
    interrupt: {
      enabled: props.activeProfile !== null,
      duringTts: true,
      onPhrase: handlePhrase,
    },
    tts: {
      enabled: true,
      interrupt: true,
      onError: () => {
        speakError.value = "Text to speech failed.";
      },
    },
  };
  const controller = api.createSpeechController(options);
  controllerRef = controller;
  return controller;
}

async function loadScript(): Promise<void> {
  if (typeof window !== "undefined" && window.SpeechClient) {
    scriptState.value = "ready";
    return;
  }
  scriptState.value = "loading";
  try {
    await loadSpeechClientScript();
    if (disposed) return;
    scriptState.value = window.SpeechClient ? "ready" : "error";
  } catch {
    if (disposed) return;
    scriptState.value = "error";
  }
}

function retryScript(): void {
  void loadScript();
}

function onVisibilityChange(): void {
  if (!document.hidden || !controllerRef) return;
  controllerRef.stop();
  status.value = controllerRef.status();
  partial.value = "";
  startError.value = "Stopped while hidden.";
}

async function start(): Promise<void> {
  busy.value = true;
  startError.value = null;
  speakError.value = null;
  phrase.value = null;
  phrasesPhrase.value = null;
  dictationNotice.value = null;
  let controller = controllerRef;
  try {
    if (!controller) {
      controller = createController();
      if (!controller) {
        scriptState.value = "error";
        return;
      }
    }
    const next = await controller.start();
    if (disposed) {
      controller.stop();
      return;
    }
    status.value = next;
    if (!next.started || !next.speech) {
      controller.stop();
      status.value = controller.status();
      startError.value = "No speech features are available.";
    }
  } catch {
    controller?.stop();
    status.value = controller?.status() ?? null;
    startError.value =
      "Speech could not start. Check microphone permission and the deployment configuration.";
  } finally {
    if (!disposed) busy.value = false;
  }
}

function stop(): void {
  const controller = controllerRef;
  if (!controller) return;
  controller.stop();
  status.value = controller.status();
  partial.value = "";
}

async function speak(): Promise<void> {
  const controller = controllerRef;
  if (!controller || !status.value?.started || !status.value.tts) return;
  const text = normalizeTtsText(ttsText.value);
  if (text.length === 0) {
    speakError.value = "Text to speech needs some speakable text.";
    return;
  }
  speakError.value = null;
  speakPoll = window.setInterval(() => {
    const current = controllerRef;
    if (current) status.value = current.status();
  }, 200);
  try {
    await controller.speak(text);
  } catch (error) {
    if (!isExpectedSpeakAbort(error)) speakError.value = speakErrorMessage(error);
  } finally {
    if (speakPoll !== null) window.clearInterval(speakPoll);
    speakPoll = null;
    if (!disposed) status.value = controllerRef?.status() ?? null;
  }
}

function stopSpeaking(): void {
  const controller = controllerRef;
  if (!controller) return;
  controller.stopSpeaking();
  status.value = controller.status();
}

function onStart(): void {
  void start();
}

function onSpeak(): void {
  void speak();
}

const canSpeak = computed(() => Boolean(status.value?.started && status.value.tts));
const interruptUnavailable = computed(() =>
  Boolean(props.activeProfile !== null && status.value?.started && !status.value.interrupt),
);
const phrasesUnavailable = computed(() =>
  Boolean(phrasesProfile.value !== null && status.value?.started && !status.value.phrases),
);
const statusFlags = computed<Array<{ label: string; active: boolean }>>(() => [
  { label: "Started", active: Boolean(status.value?.started) },
  { label: "STT", active: Boolean(status.value?.stt) },
  { label: "Phrases", active: Boolean(status.value?.phrases) },
  { label: "Interrupt", active: Boolean(status.value?.interrupt) },
  { label: "TTS", active: Boolean(status.value?.tts) },
  { label: "AEC", active: Boolean(status.value?.aec) },
  { label: "Speaking", active: Boolean(status.value?.speaking) },
]);

onMounted(() => {
  document.addEventListener("visibilitychange", onVisibilityChange);
  void loadScript();
});

onBeforeUnmount(() => {
  disposed = true;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (speakPoll !== null) window.clearInterval(speakPoll);
  speakPoll = null;
  controllerRef?.stop();
  controllerRef = null;
});
</script>

<template>
  <div class="speech-demo" :data-script-src="SPEECH_CLIENT_SRC">
    <section>
      <h2>Speech session</h2>
      <div class="session-row">
        <div class="form-field profile-field">
          <label for="phrases-profile">Phrase profile</label>
          <select
            id="phrases-profile"
            :value="phrasesProfile ?? ''"
            :disabled="busy || props.phraseProfiles.length === 0"
            @change="onProfileChange"
          >
            <option value="">None (disable phrase detection)</option>
            <option v-for="profile in props.phraseProfiles" :key="profile.id" :value="profile.id">
              {{ profile.label }} ({{ profile.id }})
            </option>
          </select>
        </div>
        <div class="form-actions session-actions">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="busy || scriptState !== 'ready' || Boolean(status?.started)"
            @click="onStart"
          >
            {{ busy ? "Starting..." : status?.started ? "Speech started" : "Start speech" }}
          </button>
          <button type="button" class="btn btn-outline" :disabled="!status?.started" @click="stop">
            Stop
          </button>
        </div>
      </div>
      <p v-if="props.phraseProfiles.length === 0" class="muted-note">
        No enabled phrase profiles are available. Phrase detection is disabled for speech sessions.
      </p>
      <p v-else-if="phrasesProfile === null" class="muted-note">
        No profile selected. Phrase detection is disabled for the next speech session.
      </p>
      <p v-else class="muted-note">
        Phrase detection only: finalized speech is matched against the selected profile without
        changing the transcript text. This selection applies when you start a speech session;
        changing it stops and recreates the speech controller. Voice interrupt uses the active
        interrupt profile selected in Admin → Speech, not this selector.
      </p>
      <p v-if="phrasesUnavailable" role="status" class="error-note">
        Phrase matching unavailable: the selected profile is missing, disabled, or could not be
        verified. Dictation and TTS remain available.
      </p>
      <p v-if="phrasesPhrase" aria-live="polite" class="live-note">{{ phrasesPhrase }}</p>
    </section>

    <p v-if="scriptState === 'loading'" class="muted-note">Loading the speech client...</p>
    <div v-if="scriptState === 'error'" class="script-error">
      <p role="status" class="error-note">
        The speech client could not be loaded. This usually means the deployment does not route
        <code> /speech/client/v1/</code> to the speech service.
      </p>
      <button type="button" class="btn btn-outline" @click="retryScript">Retry</button>
    </div>
    <p v-if="startError" role="status" class="error-note">{{ startError }}</p>

    <div class="status-flags">
      <span
        v-for="flag in statusFlags"
        :key="flag.label"
        class="status-flag"
        :class="{ inactive: !flag.active }"
      >
        {{ flag.label }}: {{ flag.active ? "on" : "off" }}
      </span>
    </div>

    <section>
      <h2>Dictation</h2>
      <p class="muted-note">
        Partial text is shown raw. Finalized text is cleaned, sentence-cased, and appended below.
        Trailing commands such as comma, period, enter, and new line are converted.
      </p>
      <div aria-live="polite" class="partial-box">
        {{ partial || "Speak to see partial text." }}
      </div>
      <div class="form-field">
        <label for="dictation">Formatted text</label>
        <textarea
          id="dictation"
          v-model="dictation"
          :maxlength="DEMO_DICTATION_MAX_CHARS"
          rows="5"
        />
        <p class="form-hint">
          {{ dictationNotice ?? `Up to ${DEMO_DICTATION_MAX_CHARS} characters are kept.` }}
        </p>
      </div>
    </section>

    <section>
      <h2>Text to speech</h2>
      <div class="form-field">
        <label for="tts-text">Text to speak</label>
        <textarea id="tts-text" v-model="ttsText" :maxlength="TTS_MAX_CHARS" rows="3" />
        <p class="form-hint">
          Up to {{ TTS_MAX_CHARS }} characters. Line breaks and control characters are collapsed to
          spaces before synthesis. The deployment may enforce a lower limit; rejected requests show
          a specific reason when the service provides one.
        </p>
      </div>
      <div class="form-actions">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!canSpeak || ttsText.trim().length === 0"
          @click="onSpeak"
        >
          Speak
        </button>
        <button
          type="button"
          class="btn btn-outline"
          :disabled="!status?.speaking"
          @click="stopSpeaking"
        >
          Stop speaking
        </button>
      </div>
      <p v-if="speakError" role="status" class="error-note">{{ speakError }}</p>
    </section>

    <section>
      <h2>Voice interrupt</h2>
      <p v-if="props.activeProfile === null" class="muted-note">
        {{
          props.activeProfileRaw === null
            ? "Interrupt disabled: no active profile is selected. An admin can choose one in Admin → Speech."
            : "Interrupt disabled: the stored active profile ID is invalid. An admin can fix it in Admin → Speech."
        }}
      </p>
      <p v-else class="muted-note">
        While text is speaking, say a configured phrase from the active profile "{{
          props.activeProfile
        }}". This is separate from the Phrase profile selector above.
      </p>
      <p v-if="interruptUnavailable" class="error-note">
        Interrupt unavailable: the active profile is missing, disabled, or could not be verified.
        Dictation and TTS remain available.
      </p>
      <p v-if="phrase" aria-live="polite" class="live-note">{{ phrase }}</p>
    </section>

    <section v-if="notices.length > 0" aria-live="polite">
      <h2>Notices</h2>
      <ul class="notices-list">
        <li v-for="(notice, index) in notices" :key="`${notice.code}-${index}`">
          <code>{{ notice.code }}</code>{{ notice.feature ? ` (${notice.feature})` : "" }}:
          {{ notice.message }}
        </li>
      </ul>
    </section>

    <p v-if="props.isDevelopment" class="form-hint">
      Local Vite dev does not proxy <code>/speech/*</code>. Use the deployed Docker/Caddy stack to
      verify the shared client, microphone, AEC, and audio.
    </p>
  </div>
</template>

<style scoped>
.speech-demo {
  display: grid;
  gap: 1.25rem;
  max-width: 780px;
}

h2 {
  font-size: 1rem;
  margin-bottom: 0.35rem;
}

.session-row {
  display: flex;
  gap: 0.75rem;
  align-items: flex-end;
  flex-wrap: wrap;
}

.profile-field {
  flex: 0 1 15rem;
}

.session-actions {
  margin-top: 0;
}

.muted-note {
  color: var(--color-muted);
  font-size: 0.85rem;
  margin-top: 0.5rem;
}

.error-note {
  color: var(--color-error);
  font-size: 0.85rem;
}

.live-note {
  font-size: 0.85rem;
}

.script-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.status-flags {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.status-flag {
  display: inline-flex;
  align-items: center;
  padding: 0.2rem 0.5rem;
  border: 1px solid var(--color-border);
  border-radius: 9999px;
  background: var(--color-surface);
  color: var(--color-text);
  font-size: 0.75rem;
  line-height: 1.2;
}

.status-flag.inactive {
  opacity: 0.45;
}

.partial-box {
  min-height: 1.5rem;
  padding: 0.4rem 0.6rem;
  border: 1px dashed var(--color-border);
  border-radius: var(--radius);
  font-size: 0.85rem;
  color: var(--color-muted);
}

.notices-list {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.8rem;
}
</style>
