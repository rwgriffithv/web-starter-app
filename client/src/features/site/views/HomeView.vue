<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import MediaBackground, {
  type BackgroundPollTarget,
} from "@/features/media/components/MediaBackground.vue";
import type { BackgroundDeliveryView } from "@/lib/media-delivery";
import type { MediaManifest } from "@/lib/media-manifest";
import { buildBackgroundView } from "@/lib/background";
import { fetchSiteBackgrounds } from "../api";

const background = ref<BackgroundDeliveryView | null>(null);
const backgroundMediaId = ref<string | null>(null);
let disposed = false;
let controller: AbortController | null = null;
let requestId = 0;

function clearBackground(): void {
  background.value = null;
  backgroundMediaId.value = null;
}

function applyHomeBackground(
  home: {
    mediaId: string;
    manifest: MediaManifest;
  } | null,
): void {
  if (!home) {
    clearBackground();
    return;
  }
  const view = buildBackgroundView(home.manifest, home.mediaId, { visibility: "public" });
  if (!view) {
    clearBackground();
    return;
  }
  background.value = view;
  backgroundMediaId.value = home.mediaId;
}

async function loadBackground(): Promise<void> {
  const id = requestId + 1;
  requestId = id;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  try {
    const { home } = await fetchSiteBackgrounds(current.signal);
    if (disposed || id !== requestId) return;
    applyHomeBackground(home);
  } catch {
    if (disposed || id !== requestId) return;
    // A background is optional; the page renders without one.
    clearBackground();
  }
}

const backgroundPoll = computed<BackgroundPollTarget | undefined>(() => {
  const mediaId = backgroundMediaId.value;
  if (!mediaId) return undefined;
  return { mediaId, urlScope: { visibility: "public" } };
});

onMounted(() => {
  void loadBackground();
});

onBeforeUnmount(() => {
  disposed = true;
  controller?.abort();
  controller = null;
});
</script>

<template>
  <main class="page">
    <MediaBackground v-if="background" :view="background" :poll="backgroundPoll" />
    <div class="container">
      <section class="hero">
        <h1>
          A production-ready Vue 3 starter with media, speech, messages, and agentic development.
        </h1>
        <p>
          Vue 3, Vite 8, TypeScript, a Go app server, PostgreSQL, an admin dashboard, shared Go
          media, speech, and message services, capability-based auth, and Docker-based deployment —
          all pre-configured and ready to go.
        </p>
        <div class="hero-actions">
          <RouterLink to="/features" class="btn btn-primary">Explore Features</RouterLink>
          <RouterLink to="/login" class="btn btn-outline">Admin Dashboard</RouterLink>
        </div>
      </section>

      <section class="cards">
        <div class="card">
          <h3>Vue 3 Single-Page App</h3>
          <p>Vue 3 components with Vite 8, Vue Router, Pinia, and strict TypeScript.</p>
        </div>
        <div class="card">
          <h3>Capability-Based Auth</h3>
          <p>
            Password login, revocable sessions, short-lived access tokens, and scoped capabilities
            for media, speech, and messages.
          </p>
        </div>
        <div class="card">
          <h3>Content-Addressed Media</h3>
          <p>
            Responsive images, video, and audio with durable derivatives and capability-gated
            private reads.
          </p>
        </div>
        <div class="card">
          <h3>Self-Hosted Speech</h3>
          <p>
            Speech-to-text, phrase detection, voice interrupt, and text to speech from a shared Go
            service.
          </p>
        </div>
        <div class="card">
          <h3>Hardened Docker Deployment</h3>
          <p>
            Caddy security gateway and Cloudflare Tunnel with no published host ports and an
            internal backend network.
          </p>
        </div>
        <div class="card">
          <h3>Agent Development Environment</h3>
          <p>Dev Container with reusable OpenCode skills and shared rules.</p>
        </div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.hero-actions {
  display: flex;
  gap: 0.75rem;
  justify-content: center;
  flex-wrap: wrap;
}
</style>
