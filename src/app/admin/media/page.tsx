import Link from "next/link";
import { BackgroundUploader } from "@/components/background-uploader";
import { Header } from "@/components/header";
import { MediaBackground } from "@/components/media-background";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  getBackground,
  publicPosterUrl,
} from "@/lib/backgrounds";
import { getSessionToken } from "@/lib/auth";
import { getMediaSettings, publicMediaUrl, type MediaSettings } from "@/lib/media-client";
import { privateBackgroundUrls } from "@/lib/private-backgrounds";
import { logServerFailure } from "@/lib/observability";
import { ClearBackgroundForm, MediaSettingsForm } from "./media-forms";

const ACCEPT = "image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm";

export default async function AdminMediaPage() {
  const homeBackground = await getBackground(HOME_BACKGROUND_KEY);
  const adminBackground = await getBackground(ADMIN_BACKGROUND_KEY);
  const homeUrl = homeBackground ? publicMediaUrl(homeBackground.mediaId, homeBackground.file) : null;
  const homePosterUrl = publicPosterUrl(homeBackground);
  const adminUrls = await privateBackgroundUrls(adminBackground, await getSessionToken());

  let mediaSettings: MediaSettings | null = null;
  try {
    mediaSettings = await getMediaSettings();
  } catch (error) {
    logServerFailure("media settings read", error);
    mediaSettings = null;
  }

  return (
    <>
      <Header title="Media" description="Backgrounds and media server limits." />
      <div style={{ maxWidth: "720px" }}>
        <div>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Home Page Background</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Public media: every visitor sees it. Images and videos are muted.
          </p>
          {homeUrl && homeBackground && (
            <MediaBackground
              url={homeUrl}
              posterUrl={homePosterUrl}
              kind={homeBackground.kind}
              variant="preview"
            />
          )}
          <BackgroundUploader target="home" accept={ACCEPT} />
          {homeBackground && (
            <ClearBackgroundForm target="home" label="Remove home background" />
          )}
        </div>

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Admin Background</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Private media: each admin render requests a short-lived{" "}
            <code>media_read_reference</code> capability for this reference. The
            grant covers the video and its poster. Uploads are stored as private;
            the same bytes can still be public if a public reference to them exists.
          </p>
          {adminUrls.url && adminBackground && (
            <MediaBackground
              url={adminUrls.url}
              posterUrl={adminUrls.posterUrl}
              kind={adminBackground.kind}
              variant="preview"
            />
          )}
          <BackgroundUploader target="admin" accept={ACCEPT} />
          {adminBackground && (
            <ClearBackgroundForm target="admin" label="Remove admin background" />
          )}
        </div>

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Private Library</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Browser tus uploads use one <code>media_upload</code> capability, and
            the grid reads with one <code>media_read_namespace</code> grant.
          </p>
          <Link href="/admin/media/library" className="btn btn-outline">
            Open library
          </Link>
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
      </div>
    </>
  );
}
