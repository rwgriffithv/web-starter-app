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
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_PAGE_SIZE,
  type MediaPickerBrowseResult,
  type MediaPickerTagPage,
} from "@/lib/media-admin-types";
import { getMediaSettings, type MediaSettings } from "@/lib/media-client";
import { listLibraryPage, listLibraryTags } from "@/lib/media-library";
import type { MediaVisibility } from "@/lib/media-manifest";
import { privateBackgroundView } from "@/lib/private-backgrounds";
import { logServerFailure } from "@/lib/observability";
import { ClearBackgroundForm, MediaSettingsForm } from "./media-forms";

const ACCEPT =
  "image/jpeg,image/png,image/webp,image/avif,video/mp4,video/webm,video/quicktime";

interface PickerPreload<T> {
  data: T | null;
  unavailable: boolean;
}

async function loadPickerBrowse(
  visibility: MediaVisibility,
): Promise<PickerPreload<MediaPickerBrowseResult>> {
  try {
    const page = await listLibraryPage({
      visibility,
      kinds: [...MEDIA_PICKER_ALLOWED_KINDS],
      limit: MEDIA_PICKER_PAGE_SIZE,
      offset: 0,
    });
    return {
      data: {
        items: page.items.map((item) => ({
          key: item.key,
          assetId: item.mediaId,
          originalName: item.originalName,
          kind: item.kind,
          visibility: item.visibility,
          tags: item.tags.map((tag) => ({ id: tag.id, name: tag.name })),
        })),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
      },
      unavailable: false,
    };
  } catch (error) {
    logServerFailure("picker browse preload", error);
    return { data: null, unavailable: true };
  }
}

async function loadPickerTags(): Promise<PickerPreload<MediaPickerTagPage>> {
  try {
    const page = await listLibraryTags({ limit: 20, offset: 0 });
    return {
      data: {
        items: page.items.map((tag) => ({
          id: tag.id,
          name: tag.name,
          referenceCount: tag.referenceCount,
        })),
        total: page.total,
        limit: page.limit,
        offset: page.offset,
      },
      unavailable: false,
    };
  } catch (error) {
    logServerFailure("picker tag preload", error);
    return { data: null, unavailable: true };
  }
}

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

  const [homePicker, adminPicker, pickerTags] = await Promise.all([
    loadPickerBrowse("public"),
    loadPickerBrowse("private"),
    loadPickerTags(),
  ]);

  let mediaSettings: MediaSettings | null = null;
  try {
    mediaSettings = await getMediaSettings();
  } catch (error) {
    logServerFailure("media settings read", error);
    mediaSettings = null;
  }

  return (
    <>
      <Header title="Media" description="Backgrounds, media library, and media server limits." />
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
          <BackgroundUploader
            target="home"
            accept={ACCEPT}
            initialBrowse={homePicker.data}
            initialBrowseUnavailable={homePicker.unavailable}
            initialTags={pickerTags.data}
            initialTagsUnavailable={pickerTags.unavailable}
          />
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
          <BackgroundUploader
            target="admin"
            accept={ACCEPT}
            initialBrowse={adminPicker.data}
            initialBrowseUnavailable={adminPicker.unavailable}
            initialTags={pickerTags.data}
            initialTagsUnavailable={pickerTags.unavailable}
          />
          {adminBackground && (
            <ClearBackgroundForm target="admin" label="Remove admin background" />
          )}
        </div>

        <div style={{ marginTop: "2rem", borderTop: "1px solid var(--color-border)", paddingTop: "1.5rem" }}>
          <h3 style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.25rem" }}>Media Library</h3>
          <p style={{ fontSize: "0.8rem", color: "var(--color-muted)", marginBottom: "0.75rem" }}>
            Browse and manage separate Public and Private library tabs, upload
            with one bounded <code>media_upload</code> capability, and organize
            references with namespace-scoped tags.
          </p>
          <Link href="/admin/media/library" className="btn btn-outline">
            Open media library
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
