import Link from "next/link";
import { BackgroundUploader } from "@/components/background-uploader";
import { Header } from "@/components/header";
import { MediaBackground } from "@/components/media-background";
import {
  ADMIN_BACKGROUND_KEY,
  HOME_BACKGROUND_KEY,
  getBackground,
  getBackgroundManifest,
  publicBackgroundView,
} from "@/lib/backgrounds";
import { getSessionToken } from "@/lib/auth";
import { getMediaSettings, type MediaSettings } from "@/lib/media-client";
import { privateBackgroundView } from "@/lib/private-backgrounds";
import { logServerFailure } from "@/lib/observability";
import { ClearBackgroundForm, MediaSettingsForm } from "./media-forms";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm,video/quicktime";

export default async function AdminMediaPage() {
  const homeBackground = await getBackground(HOME_BACKGROUND_KEY);
  const adminBackground = await getBackground(ADMIN_BACKGROUND_KEY);
  const homeManifest = await getBackgroundManifest(homeBackground);
  const homeView = homeBackground
    ? publicBackgroundView(homeManifest, homeBackground.mediaId)
    : null;
  const adminDelivery = await privateBackgroundView(
    adminBackground,
    await getSessionToken(),
  );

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
            Public media: every visitor sees it. Images use AVIF/WebP/JPEG
            sources; videos are muted and delivered as modern WebM/MP4 derivatives.
          </p>
          {homeView && homeBackground && (
            <MediaBackground
              view={homeView}
              variant="preview"
              poll={{ mediaId: homeBackground.mediaId, urlScope: { visibility: "public" } }}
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
            <code>media_read_reference</code> capability for this reference. One
            grant covers every image, video, audio, and poster derivative of the
            asset. Uploads are stored as private; the same bytes can still be
            public if a public reference to them exists.
          </p>
          {adminDelivery && (
            <MediaBackground
              view={adminDelivery.view}
              variant="preview"
              poll={{ mediaId: adminDelivery.mediaId, urlScope: adminDelivery.urlScope }}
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
            Per-IP rate limits, upload size, storage quota, image transform slots,
            and bounded video/audio transcode workers and queues.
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
