import Link from "next/link";
import { Header } from "@/components/header";

interface Feature {
  title: string;
  desc: string;
  /** When set, the whole card links to an interactive demo. */
  href?: string;
  /** Call to action shown on a linked card. */
  cta?: string;
}

const features: Feature[] = [
  { title: "Server-First App Router", desc: "React Server Components by default; Client Components only at interactive leaves, mutations through Server Actions." },
  { title: "Strict TypeScript", desc: "Strict-mode TypeScript throughout, with typed SQLite row interfaces and no any type." },
  { title: "Capability-Based Authentication", desc: "A shared Go auth service issues opaque sessions with immediate revocation, short-lived JWKS-verified access tokens, and capability JWTs that services verify. The app stores only the identity subject and its roles." },
  { title: "Basic RBAC", desc: "Admin routes gated by isAdmin() in the layout; per-user role assignments live in user_roles." },
  { title: "Admin Dashboard", desc: "User and role management, session revocation, auth/media/speech/message settings, and usage statistics." },
  { title: "Content-Addressed Media", desc: "A dedicated Go media service for content-addressed originals; AVIF/WebP/JPEG image variants, AV1/H.264 video, and Opus/AAC audio derivatives; plan-derived manifests; resumable tus uploads; public and capability-gated private reads; and public or private page backgrounds." },
  { title: "Self-Hosted Speech", desc: "Streaming speech-to-text, detection-only phrase matching, ASR-based voice interrupt, and Piper/VITS text to speech from a shared Go service.", href: "/features/speech", cta: "Try the speech demo →" },
  { title: "Messages", desc: "Point-to-point messaging between signed-in users with auth-owned display names, forwarding address verification, inbox/outbox, and admin message controls.", href: "/messages", cta: "Open messages →" },
  { title: "Isolated Service Data", desc: "Each container mounts only its own data directory; app, media, auth, speech, and message never share a volume." },
  { title: "Hardened Containers", desc: "No published ports, read-only root filesystems, dropped capabilities, no-new-privileges, and an internal-only backend network." },
  { title: "Caddy Security Gateway", desc: "Cloudflare terminates TLS at the edge; Caddy injects HSTS, CSP, and frame/content-type headers and bridges both networks." },
  { title: "Verified Backups", desc: "SQLite snapshots with checksum verification and rotation, restorable while services are stopped." },
  { title: "Health Checks", desc: "Per-service Docker healthchecks plus a minimal /api/health route for the app." },
  { title: "Agent-Ready Dev Environment", desc: "Dev Container with reusable OpenCode skills and shared rules; Playwright for E2E and Vitest for unit tests." },
  { title: "Remote Dev Shell", desc: "An optional browser-based terminal into a dedicated development container, with dictation and text to speech, reachable through a Cloudflare Tunnel." },
];

export default function FeaturesPage() {
  return (
    <main className="page">
      <div className="container">
        <Header title="Features" description="The architecture, security model, services, and tooling this starter ships with." />
        <div className="cards" style={{ marginTop: "2rem" }}>
          {features.map((f) =>
            f.href ? (
              <Link className="card card-link" key={f.title} href={f.href}>
                <h3>{f.title}</h3>
                <p>{f.desc}</p>
                <span className="card-link-cta">{f.cta ?? "Open demo →"}</span>
              </Link>
            ) : (
              <div className="card" key={f.title}>
                <h3>{f.title}</h3>
                <p>{f.desc}</p>
              </div>
            ),
          )}
        </div>
      </div>
    </main>
  );
}
