import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/header";
import { MediaAudio } from "@/components/media-audio";
import { MediaPicture } from "@/components/media-picture";
import { MediaVideo } from "@/components/media-video";
import { getSessionToken } from "@/lib/auth";
import {
  getMediaManifest,
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  type MediaManifest,
} from "@/lib/media-client";
import { libraryReferenceKey } from "@/lib/media-library";
import {
  buildMediaDelivery,
  mediaFileUrl,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { MEDIA_ID_PATTERN } from "@/lib/media-manifest";
import { privateAssetAccess } from "@/lib/private-media";
import { logServerFailure } from "@/lib/observability";
import { DerivativeDetails, formatDuration } from "./derivative-details";
import { LiveMediaAsset } from "./live-media-asset";

const DETAIL_SIZES = "(max-width: 960px) 100vw, 960px";

interface AdminMediaAssetPageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminMediaAssetPage({
  params,
}: AdminMediaAssetPageProps) {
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
  if (reference.ref.assetId !== id || !reference.asset.referenced) notFound();

  let manifest: MediaManifest;
  try {
    manifest = await getMediaManifest(id, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
  } catch (error) {
    if (error instanceof MediaServiceError && error.status === 404) notFound();
    logServerFailure("asset detail manifest", error);
    return (
      <>
        <Header title="Media Asset" description="Private asset detail." />
        <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
          The media service is unavailable. Try again shortly.
        </p>
      </>
    );
  }

  let urlScope: MediaUrlScope | null = null;
  let view: MediaDeliveryView | null = null;
  if (reference.asset.visibility === "public") {
    // Public library entries use public delivery URLs and never receive a
    // private capability.
    const scope: MediaUrlScope = { visibility: "public" };
    urlScope = scope;
    view = buildMediaDelivery(manifest, {
      fileUrl: (file) => mediaFileUrl(scope, id, file),
      sizes: DETAIL_SIZES,
      alt: manifest.originalName,
      loading: "eager",
    });
  } else {
    const access = await privateAssetAccess(id, await getSessionToken());
    if (access) {
      urlScope = { visibility: "private", capability: access.capability };
      view = buildMediaDelivery(manifest, {
        fileUrl: (file) => access.fileUrl(id, file),
        sizes: DETAIL_SIZES,
        alt: manifest.originalName,
        loading: "eager",
      });
    }
  }
  const visibilityLabel = reference.asset.visibility === "public" ? "Public" : "Private";

  return (
    <>
      <Header
        title="Media Asset"
        description="This page reads one referenced library asset's manifest. Public entries use public delivery URLs; private entries use a media_read_asset capability covering every derivative."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/media/library">← Back to library</Link>
      </p>
      {!view ? (
        <p style={{ fontSize: "0.85rem", color: "#c0392b" }}>
          {visibilityLabel} media is unavailable. The capability or media service could
          not be reached.
        </p>
      ) : view.kind === "image" ? (
        <>
          {view.picture ? (
            <MediaPicture
              picture={view.picture}
              alt={manifest.originalName}
              loading={view.loading}
              decoding={view.decoding}
              className="media-detail-picture"
            />
          ) : (
            <p style={{ fontSize: "0.85rem", color: "var(--color-muted)" }}>
              No image delivery plan is available for this asset.
            </p>
          )}
          <DerivativeDetails manifest={manifest} view={view} />
        </>
      ) : view.kind === "video" || view.kind === "audio" ? (
        view.hasPending && urlScope ? (
          <LiveMediaAsset
            key={id}
            initialManifest={manifest}
            initialView={view}
            urlScope={urlScope}
            sizes={DETAIL_SIZES}
          />
        ) : (
          <>
            {view.kind === "video" ? (
              <MediaVideo
                view={view}
                variant="player"
                label={manifest.originalName}
                className="media-detail-video"
              />
            ) : (
              <MediaAudio
                view={view}
                label={manifest.originalName}
                className="media-detail-audio"
              />
            )}
            <DerivativeDetails manifest={manifest} view={view} />
          </>
        )
      ) : (
        <p style={{ fontSize: "0.85rem" }}>
          <a href={view.url}>Download {view.originalName}</a>
        </p>
      )}
      <dl style={{ marginTop: "1.5rem", fontSize: "0.85rem" }}>
        <dt style={{ color: "var(--color-muted)" }}>Asset</dt>
        <dd>
          <code>{reference.asset.id}</code>
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Type</dt>
        <dd>
          {manifest.kind} · {manifest.mime} · {manifest.size} bytes
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Dimensions</dt>
        <dd>
          {manifest.width !== null && manifest.height !== null
            ? `${manifest.width}×${manifest.height}`
            : "—"}
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Duration</dt>
        <dd>{formatDuration(manifest.durationMs)}</dd>
        <dt style={{ color: "var(--color-muted)" }}>Library key</dt>
        <dd>
          <code>{reference.ref.key}</code>
        </dd>
        <dt style={{ color: "var(--color-muted)" }}>Visibility</dt>
        <dd>{visibilityLabel}</dd>
        <dt style={{ color: "var(--color-muted)" }}>Tags</dt>
        <dd>
          {reference.ref.tags.length === 0
            ? "None"
            : reference.ref.tags.map((tag) => tag.name).join(", ")}
        </dd>
      </dl>
    </>
  );
}
