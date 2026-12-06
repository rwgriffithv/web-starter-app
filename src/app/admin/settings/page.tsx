import { BackgroundUploader } from "@/components/background-uploader";
import { Header } from "@/components/header";
import { MediaBackground } from "@/components/media-background";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  getBackground,
  privateBackgroundUrl,
} from "@/lib/backgrounds";
import { getConfig } from "@/lib/config";
import { getMediaSettings, publicMediaUrl, type MediaSettings } from "@/lib/media-client";
import { getSiteConfig } from "@/lib/site-config";
import { ClearBackgroundForm, MediaSettingsForm, SiteNameForm } from "./settings-forms";

const ACCEPT = "image/jpeg,image/png,image/webp,image/avif,image/gif,image/svg+xml,video/mp4,video/webm";

export default async function AdminSettingsPage() {
  const cfg = getConfig();
  const siteName = getSiteConfig("site_name") || cfg.siteName;

  const homeBackground = getBackground(HOME_BACKGROUND_KEY);
  const adminBackground = getBackground(ADMIN_BACKGROUND_KEY);
  const homeUrl = homeBackground ? publicMediaUrl(homeBackground.hash, homeBackground.file) : null;
  const adminUrl = await privateBackgroundUrl(adminBackground);

  let mediaSettings: MediaSettings | null = null;
  try {
    mediaSettings = await getMediaSettings();
  } catch {
    mediaSettings = null;
  }

  return (
    <>
      <Header title="Settings" description="Manage application settings." />
      <div style={{ maxWidth: "500px" }}>
        <SiteNameForm siteName={siteName} />

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Home Page Background</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Public media: every visitor sees it. Images and videos are muted.
          </p>
          {homeUrl && homeBackground && (
            <MediaBackground url={homeUrl} kind={homeBackground.kind} variant="preview" />
          )}
          <BackgroundUploader target="home" accept={ACCEPT} />
          {homeBackground && (
            <ClearBackgroundForm target="home" label="Remove home background" />
          )}
        </div>

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Admin Background</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Private media: only signed-in admins receive a signed URL. Uploads are stored as private.
          </p>
          {adminUrl && adminBackground && (
            <MediaBackground url={adminUrl} kind={adminBackground.kind} variant="preview" />
          )}
          <BackgroundUploader target="admin" accept={ACCEPT} />
          {adminBackground && (
            <ClearBackgroundForm target="admin" label="Remove admin background" />
          )}
        </div>

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Media Server Limits</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Per-IP rate limits, upload size, storage quota, and transform capacity.
          </p>
          {mediaSettings ? (
            <MediaSettingsForm mediaSettings={mediaSettings} />
          ) : (
            <p style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>
              Media service unavailable. Start it with <code>npm run media:dev</code> to edit these limits.
            </p>
          )}
        </div>

        <div style={{ marginTop: "2rem" }}>
          <div style={{ marginBottom: "1.5rem" }}>
            <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Database</h3>
            <p style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>SQLite (WAL mode) &mdash; {(process.env.DATABASE_URL || "data/dev.db").replace(/^file:/, "")}</p>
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
