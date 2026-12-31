<script setup lang="ts">
import { RouterLink } from "vue-router";
import PageHeader from "@/components/layout/PageHeader.vue";

interface Feature {
  title: string;
  desc: string;
  /** When set, the whole card links to an interactive demo. */
  href?: string;
  /** Call to action shown on a linked card. */
  cta?: string;
}

const features: Feature[] = [
  {
    title: "Vue 3 Single-Page App",
    desc: "Vue 3 components with Vite, Vue Router, and Pinia; the Go app server owns data access and mutations across typed API routes.",
  },
  {
    title: "Strict TypeScript",
    desc: "Strict-mode TypeScript throughout, with runtime-validated API boundaries and no any type.",
  },
  {
    title: "Capability-Based Authentication",
    desc: "A shared Go auth service issues opaque sessions with immediate revocation, short-lived JWKS-verified access tokens, and capability JWTs that services verify. The app stores only the identity subject and its roles.",
  },
  {
    title: "Basic RBAC",
    desc: "Admin routes gated by the centralized router guard and server-side role checks; per-user role assignments live in user_roles.",
  },
  {
    title: "Admin Dashboard",
    desc: "User and role management, session revocation, auth/media/speech/message settings, and usage statistics.",
  },
  {
    title: "Content-Addressed Media",
    desc: "A dedicated Go media service for content-addressed originals; AVIF/WebP/JPEG image variants, AV1/H.264 video, and Opus/AAC audio derivatives; plan-derived manifests; resumable chunked uploads; public and capability-gated private reads; and public or private page backgrounds.",
  },
  {
    title: "Self-Hosted Speech",
    desc: "Streaming speech-to-text, detection-only phrase matching, ASR-based voice interrupt, and Piper/VITS text to speech from a shared Go service.",
    href: "/features/speech",
    cta: "Try the speech demo →",
  },
  {
    title: "Messages",
    desc: "Point-to-point messaging between signed-in users with auth-owned display names, forwarding address verification, inbox/outbox, and admin message controls.",
    href: "/messages",
    cta: "Open messages →",
  },
  {
    title: "Shared PostgreSQL + Media Storage",
    desc: "Each service owns a logical PostgreSQL database; durable media data is shared across replicas while scratch/tmp is excluded from backups.",
  },
  {
    title: "Hardened Containers",
    desc: "No published ports, read-only root filesystems, dropped capabilities, no-new-privileges, and an internal-only backend network.",
  },
  {
    title: "Caddy Security Gateway",
    desc: "Cloudflare terminates TLS at the edge; Caddy injects HSTS, CSP, and frame/content-type headers and bridges both networks.",
  },
  {
    title: "Verified Backups",
    desc: "Online PostgreSQL backups with manifest/checksum verification, media holds, and same-shape restore procedures.",
  },
  {
    title: "Health Checks",
    desc: "Per-service Docker healthchecks plus a minimal /api/health route for the app.",
  },
  {
    title: "Agent-Ready Dev Environment",
    desc: "Dev Container with reusable OpenCode skills and shared rules; Playwright for E2E and Vitest for unit tests.",
  },
  {
    title: "Remote Dev Shell",
    desc: "An optional browser-based terminal into a dedicated development container, with dictation and text to speech, reachable through a Cloudflare Tunnel.",
  },
];
</script>

<template>
  <main class="page">
    <div class="container">
      <PageHeader
        title="Features"
        description="The architecture, security model, services, and tooling this starter ships with."
      />
      <div class="cards features-grid">
        <template v-for="feature in features" :key="feature.title">
          <RouterLink v-if="feature.href" class="card card-link" :to="feature.href">
            <h3>{{ feature.title }}</h3>
            <p>{{ feature.desc }}</p>
            <span class="card-link-cta">{{ feature.cta ?? "Open demo →" }}</span>
          </RouterLink>
          <div v-else class="card">
            <h3>{{ feature.title }}</h3>
            <p>{{ feature.desc }}</p>
          </div>
        </template>
      </div>
    </div>
  </main>
</template>

<style scoped>
.features-grid {
  margin-top: 2rem;
}
</style>
