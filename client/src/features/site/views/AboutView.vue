<script setup lang="ts">
import PageHeader from "@/components/layout/PageHeader.vue";
</script>

<template>
  <main class="page">
    <div class="container">
      <PageHeader title="About" description="How this starter is built and what makes it tick." />

      <div class="prose">
        <h2>Architecture</h2>
        <p>
          The app is a Vue 3 single-page application bundled by Vite and served statically by Caddy.
          The browser talks to an app-owned Go server over <code>/api/*</code>; the server owns
          PostgreSQL-backed roles and crypto state, session mediation, capability minting, and
          orchestration of the shared backend services. Client views stay presentational and keep
          data access in feature API modules, with centralized router guards for navigation policy.
        </p>
        <p>
          The project is split across three layers. This repository owns the application code and
          PostgreSQL schema. <strong>agent-dev-env</strong> owns the development environment: the
          Dev Container, reusable skills, shared rules, and an optional browser-based remote dev
          shell. <strong>web-deploy-env</strong> owns deployment: seven long-running Docker services
          (app, media, auth, speech, message, Caddy, and Cloudflare Tunnel) plus a one-shot seed
          job, across three networks: the backend network is internal-only and a separate
          message-only egress network provides outbound SMTP. The app is TypeScript and Go; the app
          server and the provided media, auth, speech, and message services are Go binaries shipped
          with the deployment toolkit.
        </p>
        <p>
          Authentication is delegated to the shared auth service, which manages accounts, passwords,
          opaque sessions with immediate revocation, short-lived JWKS-verified access tokens, and
          capability JWTs. This app stores only the identity subject plus its own role assignments
          in <strong>user_roles</strong>, enforces admin access with a router guard for navigation
          and authoritative role checks on the Go server, and asks the auth service for short-lived
          scoped capabilities &mdash; service tokens never reach the browser.
        </p>

        <h2>Hardening</h2>
        <p>
          The deployment publishes no host ports: Cloudflare Tunnel is the sole ingress, and Caddy
          is the only service bridging the frontend and backend networks. Containers run with
          read-only root filesystems, all capabilities dropped, and no-new-privileges. Persistent
          state is bind-mounted per service, so the app, media, auth, speech, and message containers
          never share a volume.
        </p>

        <h2>Stack</h2>
        <ul class="stack-list">
          <li><strong>Framework:</strong> Vue 3 + Vite 8 + Vue Router + Pinia</li>
          <li><strong>Language:</strong> TypeScript (strict mode) + Go</li>
          <li><strong>Database:</strong> PostgreSQL, one logical database per service</li>
          <li>
            <strong>Services:</strong> Go app server plus Go media, auth, speech, and message
            servers (web-deploy-env)
          </li>
          <li>
            <strong>Deployment:</strong> Docker Compose by default, optional K3s + Helm fleet, with
            Caddy + Cloudflare Tunnel
          </li>
          <li><strong>Testing:</strong> Vitest (unit) + Playwright (E2E)</li>
          <li><strong>AI Development:</strong> OpenCode (Ollama optional)</li>
        </ul>

        <h2>Design Philosophy</h2>
        <p>
          The starter separates concerns so improvements propagate. Updates to either toolkit flow
          to every downstream project through
          <strong> git submodule update --remote</strong>, while this repository customizes its
          behavior through <strong>rules/</strong>, <strong> AGENTS.md</strong>, and its own
          <strong> package.json</strong>.
        </p>
      </div>
    </div>
  </main>
</template>

<style scoped>
.prose {
  max-width: 700px;
  margin-top: 2rem;
}

.prose h2 {
  margin: 2rem 0 1rem;
}

.prose h2:first-child {
  margin-top: 0;
}

.prose p {
  margin-bottom: 1rem;
  color: var(--color-muted);
}

.stack-list {
  color: var(--color-muted);
  line-height: 2;
  list-style: disc;
  padding-left: 1.25rem;
}
</style>
