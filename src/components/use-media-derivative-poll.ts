"use client";

import { useEffect, useRef } from "react";
import {
  isMediaManifestBatch,
  MAX_MEDIA_MANIFEST_BATCH_IDS,
  type MediaManifest,
} from "@/lib/media-manifest";

export const DERIVATIVE_POLL_INTERVAL_MS = 2_500;
/** Maximum video transcode window (30 min) plus grace for bounded polling. */
export const DERIVATIVE_POLL_MAX_MS = 35 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type DerivativeStatusSource = "admin" | "home-background";

export interface DerivativePollOptions {
  /** Poll only while at least one rendered derivative is pending/running. */
  pending: boolean;
  /** Asset ids to refresh; only pending assets are requested. */
  assetIds: string[];
  /** Selects the authorized status endpoint. */
  source: DerivativeStatusSource;
  /** Receives validated manifest/status payloads; never contains URLs or tokens. */
  onManifests: (manifests: MediaManifest[]) => void;
}

function hasPlayingMedia(): boolean {
  if (typeof document === "undefined") return false;
  for (const element of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
    // Decorative auto-playing backgrounds may remount when their ready-source
    // set changes; only user-started playback pauses polling.
    if (element.autoplay) continue;
    if (!element.paused && !element.ended) return true;
  }
  return false;
}

interface StatusRequest {
  url: string;
  init: RequestInit;
}

function statusRequests(
  source: DerivativeStatusSource,
  assetIds: string[],
): StatusRequest[] {
  if (source === "home-background") {
    const assetId = assetIds[0];
    if (!assetId) return [];
    return [
      {
        url: `/api/media/background-status?assetId=${encodeURIComponent(assetId)}`,
        init: {
          method: "GET",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      },
    ];
  }
  if (assetIds.length === 0) return [];
  const requests: StatusRequest[] = [];
  for (let offset = 0; offset < assetIds.length; offset += MAX_MEDIA_MANIFEST_BATCH_IDS) {
    const chunk = assetIds.slice(offset, offset + MAX_MEDIA_MANIFEST_BATCH_IDS);
    requests.push({
      url: "/api/admin/media/derivative-status",
      init: {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetIds: chunk }),
        cache: "no-store",
      },
    });
  }
  return requests;
}

async function readManifests(response: Response): Promise<MediaManifest[] | null> {
  if (!response.ok) return null;
  const payload: unknown = await response.json().catch(() => null);
  return isMediaManifestBatch(payload) ? payload.items : null;
}

/**
 * Bounded status-only polling for manifests with pending/running derivatives.
 * The media service completes work outside the app's request lifecycle, so a
 * client leaf polls app endpoints that return manifests/status without URLs or
 * tokens and rebuilds sources against the existing capability scope. User
 * playback pauses polling so a playing element is never replaced mid-stream;
 * decorative auto-playing backgrounds keep polling.
 */
export function useMediaDerivativePoll({
  pending,
  assetIds,
  source,
  onManifests,
}: DerivativePollOptions): void {
  const assetIdsRef = useRef(assetIds);
  const sourceRef = useRef(source);
  const onManifestsRef = useRef(onManifests);

  useEffect(() => {
    assetIdsRef.current = assetIds;
    sourceRef.current = source;
    onManifestsRef.current = onManifests;
  });

  useEffect(() => {
    if (!pending) return;
    const startedAt = Date.now();
    let timer: number | null = null;
    let activeController: AbortController | null = null;
    let requestTimeout: number | null = null;
    let inFlight = false;
    let disposed = false;

    const tick = (): void => {
      if (disposed) return;
      if (Date.now() - startedAt >= DERIVATIVE_POLL_MAX_MS) {
        if (timer !== null) window.clearInterval(timer);
        return;
      }
      if (hasPlayingMedia() || inFlight) return;
      const requests = statusRequests(sourceRef.current, assetIdsRef.current);
      if (requests.length === 0) return;

      inFlight = true;
      const controller = new AbortController();
      activeController = controller;
      const resetTimeout = (): void => {
        if (requestTimeout !== null) window.clearTimeout(requestTimeout);
        requestTimeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      };
      resetTimeout();
      void (async () => {
        const received: MediaManifest[] = [];
        let delivered = false;
        try {
          for (const request of requests) {
            if (disposed) break;
            const response = await fetch(request.url, {
              ...request.init,
              signal: controller.signal,
            });
            // Each chunk in the batch gets its own bounded request budget.
            resetTimeout();
            const manifests = await readManifests(response);
            if (manifests !== null) {
              received.push(...manifests);
              delivered = true;
            }
          }
        } catch {
          // Best-effort: the next interval retries until the poll window ends.
        } finally {
          if (requestTimeout !== null) {
            window.clearTimeout(requestTimeout);
            requestTimeout = null;
          }
          if (activeController === controller) activeController = null;
          inFlight = false;
          if (!disposed && delivered) onManifestsRef.current(received);
        }
      })();
    };

    timer = window.setInterval(tick, DERIVATIVE_POLL_INTERVAL_MS);
    return () => {
      disposed = true;
      if (timer !== null) window.clearInterval(timer);
      if (requestTimeout !== null) {
        window.clearTimeout(requestTimeout);
        requestTimeout = null;
      }
      activeController?.abort();
    };
  }, [pending]);
}
