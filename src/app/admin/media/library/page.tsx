import Link from "next/link";
import { Header } from "@/components/header";
import { LibraryUploader } from "@/components/library-uploader";
import {
  MediaLibraryGrid,
  type MediaLibraryCardView,
} from "@/components/media-library-grid";
import { getSessionToken } from "@/lib/auth";
import {
  getLibraryManifests,
  listLibraryItems,
  type LibraryItem,
} from "@/lib/media-library";
import type { MediaManifest } from "@/lib/media-client";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { logServerFailure } from "@/lib/observability";
import { privateLibraryAccess } from "@/lib/private-media";
import { uploadMaxParallel } from "@/lib/upload-limits";
import { deleteLibraryItemAction } from "./actions";

const CARD_SIZES = "(max-width: 640px) 100vw, 14rem";

function kindLabel(manifest: MediaManifest | null, item: LibraryItem): string {
  return manifest ? `${manifest.kind} · ${manifest.mime}` : item.ext;
}

export default async function AdminMediaLibraryPage() {
  const maxParallel = uploadMaxParallel();
  let items: LibraryItem[] = [];
  try {
    items = await listLibraryItems();
  } catch (error) {
    logServerFailure("library listing", error);
  }
  const manifests = await getLibraryManifests(items);
  const access = await privateLibraryAccess(await getSessionToken());
  const urlScope: MediaUrlScope | null = access
    ? { visibility: "private", capability: access.capability }
    : null;

  const cards: MediaLibraryCardView[] = items.map((item) => {
    const manifest = manifests.get(item.mediaId) ?? null;
    const view: MediaDeliveryView | null =
      manifest && access
        ? buildMediaDelivery(manifest, {
            fileUrl: (file) => access.fileUrl(item.mediaId, file),
            sizes: CARD_SIZES,
            alt: item.originalName,
          })
        : null;
    return {
      key: item.key,
      mediaId: item.mediaId,
      originalName: item.originalName,
      kindLabel: kindLabel(manifest, item),
      badge: mediaDerivativeBadge(view),
      view,
    };
  });

  return (
    <>
      <Header
        title="Private Library"
        description="Uploads use a bounded media_upload capability; the grid reads manifests and media with one media_read_namespace capability."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/media">← Back to media</Link>
      </p>
      <LibraryUploader maxParallel={maxParallel} />

      {items.length === 0 ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          No library media yet. Upload an image, video, or audio file above.
        </p>
      ) : (
        <MediaLibraryGrid
          cards={cards}
          sizes={CARD_SIZES}
          urlScope={urlScope}
          deleteAction={deleteLibraryItemAction}
        />
      )}
    </>
  );
}
