"use client";

import Link from "next/link";
import { useState } from "react";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  mediaFileUrlBuilder,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { LibraryDeleteForm, type LibraryDeleteAction } from "./library-delete-form";
import { MediaAudio } from "./media-audio";
import { MediaPicture } from "./media-picture";
import { MediaVideo } from "./media-video";
import { useMediaDerivativePoll } from "./use-media-derivative-poll";

export interface MediaLibraryCardView {
  key: string;
  mediaId: string;
  originalName: string;
  kindLabel: string;
  badge: string | null;
  view: MediaDeliveryView | null;
}

export interface MediaLibraryGridProps {
  cards: MediaLibraryCardView[];
  /** HTML sizes used when rebuilding card views from polled status. */
  sizes: string;
  /** Existing private capability scope shared by every card; null disables polling. */
  urlScope: MediaUrlScope | null;
  /** Server Action that removes one card's library reference. */
  deleteAction: LibraryDeleteAction;
}

/**
 * One client boundary rebuilds pending cards from status-only manifest polls
 * using the grid's existing namespace capability scope, without re-minting or
 * replacing capability URLs.
 */
export function MediaLibraryGrid({ cards, sizes, urlScope, deleteAction }: MediaLibraryGridProps) {
  const [polled, setPolled] = useState(() => ({ base: cards, cards }));
  // Prop changes (new server render) replace local polled updates without an
  // effect by snapshotting which cards the local state was derived from.
  const liveCards = polled.base === cards ? polled.cards : cards;

  const pendingAssetIds = liveCards.flatMap((card) => {
    const view = card.view;
    return view &&
      (view.kind === "video" || view.kind === "audio") &&
      view.hasPending
      ? [card.mediaId]
      : [];
  });

  useMediaDerivativePoll({
    pending: urlScope !== null && pendingAssetIds.length > 0,
    assetIds: pendingAssetIds,
    source: "admin",
    onManifests: (manifests) => {
      if (!urlScope) return;
      const byId = new Map(manifests.map((manifest) => [manifest.assetId, manifest]));
      setPolled((current) => {
        const currentCards = current.base === cards ? current.cards : cards;
        let changed = false;
        const nextCards = currentCards.map((card) => {
          const manifest = byId.get(card.mediaId);
          if (!manifest || !card.view) return card;
          if (manifest.kind !== "video" && manifest.kind !== "audio") return card;
          const view = buildMediaDelivery(manifest, {
            fileUrl: mediaFileUrlBuilder(urlScope, manifest.assetId),
            sizes,
            alt: card.originalName,
          });
          if (view.kind !== "video" && view.kind !== "audio") return card;
          changed = true;
          return { ...card, badge: mediaDerivativeBadge(view), view };
        });
        return changed ? { base: cards, cards: nextCards } : current;
      });
    },
  });

  return (
    <div className="media-library-grid">
      {liveCards.map(({ key, mediaId, originalName, kindLabel, badge, view }) => (
        <div key={key} className="media-library-card">
          <div className="media-library-preview">
            {view?.kind === "image" && view.picture ? (
              <MediaPicture
                picture={view.picture}
                alt={originalName}
                loading="lazy"
                decoding="async"
                className="media-library-picture"
              />
            ) : view?.kind === "video" ? (
              <MediaVideo
                view={view}
                variant="player"
                label={originalName}
                showStatus={false}
              />
            ) : view?.kind === "audio" ? (
              <MediaAudio
                view={view}
                label={originalName}
                showStatus={false}
              />
            ) : view?.kind === "document" ? (
              <a href={view.url}>Download {view.originalName}</a>
            ) : (
              <span style={{ fontSize: "0.8rem", color: "var(--color-muted)" }}>
                Media unavailable
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Link
              href={`/admin/media/asset/${mediaId}`}
              style={{ fontSize: "0.85rem", fontWeight: 600, color: "inherit" }}
            >
              {originalName}
            </Link>
            {badge && <span className="badge">{badge}</span>}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--color-muted)" }}>
            {kindLabel}
          </div>
          <LibraryDeleteForm mediaId={mediaId} deleteAction={deleteAction} />
        </div>
      ))}
    </div>
  );
}
