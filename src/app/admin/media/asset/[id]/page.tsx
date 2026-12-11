import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/header";
import { getSessionToken } from "@/lib/auth";
import {
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
} from "@/lib/media-client";
import { libraryReferenceKey, parseLibraryPayload } from "@/lib/media-library";
import { privateAssetUrls } from "@/lib/private-media";
import { logServerFailure } from "@/lib/observability";

const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;

export default async function AdminMediaAssetPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!MEDIA_ID_PATTERN.test(id)) notFound();

  let reference;
  try {
    reference = await getMediaReference(mediaReferenceNamespace(), libraryReferenceKey(id), {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) notFound();
    logServerFailure("asset detail reference", error);
    return (
      <>
        <Header title="Media Asset" description="Private asset detail." />
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          The media service is unavailable. Try again shortly.
        </p>
      </>
    );
  }

  const payload = parseLibraryPayload(reference.ref.payload);
  if (!payload || reference.ref.assetId !== id || !reference.asset.referenced) notFound();

  const urls = await privateAssetUrls(
    { mediaId: id, file: payload.file, kind: payload.kind },
    await getSessionToken(),
  );

  return (
    <>
      <Header
        title="Media Asset"
        description="This page reads one asset with a media_read_asset capability; the same grant covers a video poster."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/media/library">← Back to library</Link>
      </p>
      {!urls ? (
        <p style={{ fontSize: "0.85rem", color: "#c0392b" }}>
          Private media is unavailable. The capability or media service could not
          be reached.
        </p>
      ) : payload.kind === "image" ? (
        <Image
          src={urls.url}
          alt={reference.asset.originalName}
          width={reference.asset.width ?? 1280}
          height={reference.asset.height ?? 720}
          unoptimized
          style={{ maxWidth: "100%", height: "auto", borderRadius: "var(--radius)" }}
        />
      ) : payload.kind === "video" ? (
        <video
          src={urls.url}
          poster={urls.posterUrl ?? undefined}
          controls
          preload="metadata"
          style={{ maxWidth: "100%", borderRadius: "var(--radius)" }}
        />
      ) : (
        <p style={{ fontSize: "0.85rem" }}>
          <a href={urls.url}>Download {reference.asset.originalName}</a>
        </p>
      )}
      <dl style={{ marginTop: "1.5rem", fontSize: "0.85rem" }}>
        <dt style={{ color: "var(--color-muted)" }}>Asset</dt>
        <dd>
          <code>{reference.asset.id}</code>
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Type</dt>
        <dd>
          {reference.asset.kind} · {reference.asset.mime} · {reference.asset.size} bytes
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Library key</dt>
        <dd>
          <code>{reference.ref.key}</code>
        </dd>
      </dl>
    </>
  );
}
