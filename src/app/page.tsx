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
          <h1>A production-ready Next.js starter with agentic development.</h1>
          <p>
            A production-ready starter with Next.js App Router, SQLite, admin dashboard,
            and Docker-based deployment — all pre-configured and ready to go.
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
            <h3>Session-Based Authentication</h3>
            <p>Password login, an opaque revocable session cookie, short-lived Ed25519 access tokens, and rate limits from the shared auth service. The app owns roles only.</p>
          </div>
          <div className="card">
            <h3>Content-Addressed Media Server</h3>
            <p>Responsive image, video, and audio delivery with durable derivatives, resumable tus uploads, and capability-gated private reads from a dedicated media service.</p>
          </div>
          <div className="card">
            <h3>Hardened Docker Deployment</h3>
            <p>Caddy security gateway and Cloudflare Tunnel with no published host ports, read-only root filesystems, and an internal backend network.</p>
          </div>
          <div className="card">
            <h3>Isolated SQLite Storage</h3>
            <p>WAL-mode SQLite per service, one volume per container, with checksum-verified rotating backups.</p>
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
