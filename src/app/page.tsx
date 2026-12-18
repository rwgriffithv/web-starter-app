import Link from "next/link";
import { MediaBackground } from "@/components/media-background";
import {
  HOME_BACKGROUND_KEY,
  getBackground,
  getBackgroundManifest,
  publicBackgroundView,
} from "@/lib/backgrounds";

// Reads the media reference on every request; must not be prerendered.
export const dynamic = "force-dynamic";

export default async function HomePage() {
  const background = await getBackground(HOME_BACKGROUND_KEY);
  const manifest = await getBackgroundManifest(background);
  const backgroundView = background ? publicBackgroundView(manifest, background.mediaId) : null;
  return (
    <main className="page">
      {backgroundView && background && (
        <MediaBackground
          view={backgroundView}
          poll={{ mediaId: background.mediaId, urlScope: { visibility: "public" } }}
        />
      )}
      <div className="container">
        <section className="hero">
          <h1>A production-ready Next.js starter with media, speech, and agentic development.</h1>
          <p>
            Next.js App Router, SQLite, an admin dashboard, shared Go media and speech
            services, capability-based auth, and Docker-based deployment — all
            pre-configured and ready to go.
          </p>
          <div style={{ display: "flex", gap: "0.75rem", justifyContent: "center" }}>
            <Link href="/features" className="btn btn-primary">
              Explore Features
            </Link>
            <Link href="/login" className="btn btn-outline">
              Admin Dashboard
            </Link>
          </div>
        </section>

        <section className="cards">
          <div className="card">
            <h3>Server-First Next.js 16</h3>
            <p>App Router, Server Components, and Server Actions with strict TypeScript from UI to database.</p>
          </div>
          <div className="card">
            <h3>Capability-Based Auth</h3>
            <p>Password login, opaque revocable sessions, short-lived Ed25519 access tokens, and scoped capability JWTs for media and speech. The app owns roles only.</p>
          </div>
          <div className="card">
            <h3>Content-Addressed Media</h3>
            <p>Responsive AVIF/WebP/JPEG images, AV1/H.264 video, and Opus/AAC audio with durable derivatives, plan-derived manifests, resumable tus uploads, and capability-gated private reads.</p>
          </div>
          <div className="card">
            <h3>Self-Hosted Speech</h3>
            <p>Streaming speech-to-text, detection-only phrase matching, ASR-based voice interrupt, and Piper/VITS text to speech, with capability-gated recognition and synthesis and no browser speech APIs.</p>
          </div>
          <div className="card">
            <h3>Hardened Docker Deployment</h3>
            <p>Caddy security gateway and Cloudflare Tunnel with no published host ports, read-only root filesystems, and an internal backend network.</p>
          </div>
          <div className="card">
            <h3>Isolated SQLite Storage</h3>
            <p>WAL-mode SQLite per service (app, media, auth, speech), one volume per container, with checksum-verified rotating backups.</p>
          </div>
          <div className="card">
            <h3>Agent Development Environment</h3>
            <p>Dev Container with reusable OpenCode skills and shared rules for research, testing, and scaffolding.</p>
          </div>
        </section>
      </div>
    </main>
  );
}
