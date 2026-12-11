import Link from "next/link";
import { Header } from "@/components/header";
import { LibraryUploader } from "@/components/library-uploader";
import { MediaBackground } from "@/components/media-background";
import { getSessionToken } from "@/lib/auth";
import { listLibraryItems, type LibraryItem } from "@/lib/media-library";
import { privateLibraryUrls } from "@/lib/private-media";
import { logServerFailure } from "@/lib/observability";

export default async function AdminMediaLibraryPage() {
  let items: LibraryItem[] = [];
  try {
    items = await listLibraryItems();
  } catch (error) {
    logServerFailure("library listing", error);
  }
  const urls = await privateLibraryUrls(items, await getSessionToken());

  return (
    <>
      <Header
        title="Private Library"
        description="Uploads use a bounded media_upload capability; the grid reads with one media_read_namespace capability."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/media">← Back to media</Link>
      </p>
      <LibraryUploader />

      {items.length === 0 ? (
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          No library media yet. Upload an image or video above.
        </p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 14rem), 1fr))",
            gap: "1rem",
            marginTop: "1.5rem",
          }}
        >
          {items.map((item) => {
            const urlsForItem = urls.get(item.mediaId);
            return (
              <Link
                key={item.key}
                href={`/admin/media/asset/${item.mediaId}`}
                style={{ color: "inherit", textDecoration: "none" }}
              >
                <div style={{ maxWidth: "none" }}>
                  {urlsForItem && (item.kind === "image" || item.kind === "video") ? (
                    <MediaBackground
                      url={urlsForItem.url}
                      posterUrl={urlsForItem.posterUrl}
                      kind={item.kind}
                      variant="preview"
                    />
                  ) : (
                    <div
                      className="media-background-preview"
                      style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
                    >
                      <span style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>
                        Media unavailable
                      </span>
                    </div>
                  )}
                  <div style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                    {item.originalName}
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
                    {item.kind} · {item.mime}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
