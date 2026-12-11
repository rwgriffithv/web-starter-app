import { Header } from "@/components/header";

const features = [
  { title: "Server-First App Router", desc: "React Server Components by default; Client Components only at interactive leaves, mutations through Server Actions." },
  { title: "Strict TypeScript", desc: "Strict-mode TypeScript throughout, with typed SQLite row interfaces and no any type." },
  { title: "Token-Based Authentication", desc: "Shared Go auth service issues opaque sessions with immediate revocation and short-lived JWKS-verified access tokens; the app stores only the identity subject." },
  { title: "Basic RBAC", desc: "Admin routes gated by isAdmin() in the layout; per-user role assignments live in user_roles." },
  { title: "Admin Dashboard", desc: "User management, role assignment, media and auth views, and usage statistics." },
  { title: "Content-Addressed Media", desc: "Dedicated Go media service for originals, image derivatives, resumable tus uploads, and capability-gated private reads." },
  { title: "Isolated Service Data", desc: "Each container mounts only its own data directory; app, media, and auth never share a volume." },
  { title: "Hardened Containers", desc: "No published ports, read-only root filesystems, dropped capabilities, no-new-privileges, and an internal-only backend network." },
  { title: "Caddy Security Gateway", desc: "Cloudflare terminates TLS at the edge; Caddy injects HSTS, CSP, and frame/content-type headers and bridges both networks." },
  { title: "Verified Backups", desc: "SQLite snapshots with checksum verification and rotation, restorable while services are stopped." },
  { title: "Health Checks", desc: "Per-service Docker healthchecks plus a minimal /api/health route for the app." },
  { title: "Agent-Ready Dev Environment", desc: "Dev Container with reusable OpenCode skills and shared rules; Playwright for E2E, Vitest for unit tests." },
];

export default function FeaturesPage() {
  return (
    <main className="page">
      <div className="container">
        <Header title="Features" description="The architecture, security model, and tooling this starter ships with." />
        <div className="cards" style={{ marginTop: "2rem" }}>
          {features.map((f) => (
            <div className="card" key={f.title}>
              <h3>{f.title}</h3>
              <p>{f.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
