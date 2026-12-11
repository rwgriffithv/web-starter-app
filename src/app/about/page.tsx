import { Header } from "@/components/header";

export default function AboutPage() {
  return (
    <main className="page">
      <div className="container">
        <Header
          title="About"
          description="How this starter is built and what makes it tick."
        />

        <div style={{ maxWidth: "700px", marginTop: "2rem" }}>
          <h2 style={{ marginBottom: "1rem" }}>Architecture</h2>
          <p style={{ marginBottom: "1rem", color: "var(--color-muted)" }}>
            The app follows a server-first architecture with Next.js App Router.
            All data fetching and mutations happen on the server via Server Components
            and Server Actions. Client Components are only used where interactivity
            is required.
          </p>
          <p style={{ marginBottom: "1rem", color: "var(--color-muted)" }}>
            The project is split across three layers. This repository owns the
            application code and SQLite schema. <strong>agent-dev-env</strong> owns
            the development environment: the Dev Container, reusable skills, and
            shared rules. <strong>web-deploy-env</strong> owns deployment: five
            Docker services (app, media, auth, Caddy, and Cloudflare Tunnel)
            across two networks, with the backend network internal-only. The
            app is TypeScript end to end; the provided backend services
            (media and auth) are Go binaries shipped by web-deploy-env.
          </p>
          <p style={{ marginBottom: "1rem", color: "var(--color-muted)" }}>
            Authentication is delegated to the shared auth service, which manages
            accounts, passwords, opaque sessions, and short-lived JWKS-verified
            access tokens with immediate revocation. This app stores only the
            identity subject plus its own role assignments in
            <strong>user_roles</strong>, and enforces admin access with an
            <strong> isAdmin()</strong> check in the admin layout.
          </p>

          <h2 style={{ margin: "2rem 0 1rem" }}>Hardening</h2>
          <p style={{ color: "var(--color-muted)" }}>
            The deployment publishes no host ports: Cloudflare Tunnel is the sole
            ingress, and Caddy is the only service bridging the frontend and backend
            networks. Containers run with read-only root filesystems, all capabilities
            dropped, and no-new-privileges. Persistent state is bind-mounted per
            service, so the app, media, and auth containers never share a volume.
          </p>

          <h2 style={{ margin: "2rem 0 1rem" }}>Stack</h2>
          <ul style={{ color: "var(--color-muted)", lineHeight: 2 }}>
            <li><strong>Framework:</strong> Next.js 16 (App Router)</li>
            <li><strong>Language:</strong> TypeScript (strict mode)</li>
            <li><strong>Database:</strong> SQLite via better-sqlite3 (WAL mode)</li>
            <li><strong>Services:</strong> Go media and auth servers (web-deploy-env)</li>
            <li><strong>Deployment:</strong> Docker Compose + Caddy + Cloudflare Tunnel</li>
            <li><strong>Testing:</strong> Vitest (unit) + Playwright (E2E)</li>
            <li><strong>AI Development:</strong> OpenCode + Ollama</li>
          </ul>

          <h2 style={{ margin: "2rem 0 1rem" }}>Design Philosophy</h2>
          <p style={{ color: "var(--color-muted)" }}>
            The starter separates concerns so improvements propagate. Updates to
            either toolkit flow to every downstream project through
            <strong> git submodule update --remote</strong>, while this repository
            customizes its behavior through <strong>rules/</strong>,
            <strong> AGENTS.md</strong>, and its own <strong>package.json</strong>.
          </p>
        </div>
      </div>
    </main>
  );
}
