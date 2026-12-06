import { Header } from "@/components/header";
import { getConfig } from "@/lib/config";
import { getSiteConfig } from "@/lib/site-config";
import { SiteNameForm } from "./settings-forms";

export default function AdminSettingsPage() {
  const cfg = getConfig();
  const siteName = getSiteConfig("site_name") || cfg.siteName;

  return (
    <>
      <Header title="General Settings" description="Application name and runtime information." />
      <div style={{ maxWidth: "500px" }}>
        <SiteNameForm siteName={siteName} />

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <div style={{ marginBottom: "1.5rem" }}>
            <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Database</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>SQLite (WAL mode) &mdash; {(process.env.DATABASE_URL || "data/app/sqlite/dev.db").replace(/^file:/, "")}</p>
          </div>
          <div style={{ marginBottom: "1.5rem" }}>
            <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Build</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>Next.js 16 &middot; TypeScript (strict) &middot; App Router</p>
          </div>
        </div>
      </div>
    </>
  );
}
