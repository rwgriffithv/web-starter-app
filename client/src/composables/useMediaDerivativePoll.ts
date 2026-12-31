import { onScopeDispose, toValue, watch, type MaybeRefOrGetter } from "vue";
import { MAX_MEDIA_MANIFEST_BATCH_IDS, type MediaManifest } from "@/lib/media-manifest";
import { fetchDerivativeStatus, fetchPublicBackgroundStatus } from "@/features/media/api";

export const DERIVATIVE_POLL_INTERVAL_MS = 2_500;
/** Maximum video transcode window (30 min) plus grace for bounded polling. */
export const DERIVATIVE_POLL_MAX_MS = 35 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export type DerivativeStatusSource = "admin" | "home-background";

export interface DerivativePollOptions {
  /** Poll only while at least one rendered derivative is pending/running. */
  pending: MaybeRefOrGetter<boolean>;
  /** Asset ids to refresh; only pending assets are requested. */
  assetIds: MaybeRefOrGetter<string[]>;
  /** Selects the authorized status endpoint. */
  source: MaybeRefOrGetter<DerivativeStatusSource>;
  /** Receives validated manifest/status payloads; never contains URLs or tokens. */
  onManifests: (manifests: MediaManifest[]) => void;
  /** Receives a failed status poll; the hook keeps its bounded retry schedule. */
  onError?: (error: unknown) => void;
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

async function requestWithTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  onController: (controller: AbortController | null) => void,
): Promise<T> {
  const controller = new AbortController();
  onController(controller);
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    window.clearTimeout(timeout);
    onController(null);
  }
}

/**
 * Bounded status-only polling for manifests with pending/running derivatives.
 * The media service completes work outside the app's request lifecycle, so a
 * client leaf polls app endpoints that return manifests/status without URLs or
 * tokens and rebuilds sources against the existing capability scope. User
 * playback pauses polling so a playing element is never replaced mid-stream;
 * decorative auto-playing backgrounds keep polling.
 */
export function useMediaDerivativePoll(options: DerivativePollOptions): void {
  let stopCurrent: (() => void) | null = null;

  const stop = (): void => {
    if (stopCurrent) {
      stopCurrent();
      stopCurrent = null;
    }
  };

  const start = (): void => {
    stop();
    const startedAt = Date.now();
    let timer: number | null = null;
    let activeController: AbortController | null = null;
    let inFlight = false;
    let disposed = false;

    const tick = (): void => {
      if (disposed) return;
      if (Date.now() - startedAt >= DERIVATIVE_POLL_MAX_MS) {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        return;
      }
      if (hasPlayingMedia() || inFlight) return;
      const assetIds = toValue(options.assetIds);
      const source = toValue(options.source);
      let chunks: string[][];
      if (source === "home-background") {
        const assetId = assetIds[0];
        if (!assetId) return;
        chunks = [[assetId]];
      } else {
        if (assetIds.length === 0) return;
        chunks = [];
        for (let offset = 0; offset < assetIds.length; offset += MAX_MEDIA_MANIFEST_BATCH_IDS) {
          chunks.push(assetIds.slice(offset, offset + MAX_MEDIA_MANIFEST_BATCH_IDS));
        }
      }

      inFlight = true;
      void (async () => {
        const received: MediaManifest[] = [];
        let delivered = false;
        try {
          for (const chunk of chunks) {
            if (disposed) break;
            const manifests = await requestWithTimeout(
              (signal) => {
                if (source === "home-background") {
                  const assetId = chunk[0];
                  return assetId === undefined
                    ? Promise.resolve([])
                    : fetchPublicBackgroundStatus(assetId, signal);
                }
                return fetchDerivativeStatus(chunk, signal);
              },
              (controller) => {
                activeController = controller;
              },
            );
            received.push(...manifests);
            delivered = true;
          }
        } catch (error) {
          if (!disposed) {
            if (options.onError) options.onError(error);
            else console.warn("Media derivative status polling failed.", error);
          }
        } finally {
          activeController = null;
          inFlight = false;
          if (!disposed && delivered) options.onManifests(received);
        }
      })();
    };

    timer = window.setInterval(tick, DERIVATIVE_POLL_INTERVAL_MS);
    stopCurrent = () => {
      disposed = true;
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      activeController?.abort();
      activeController = null;
    };
  };

  watch(
    () => Boolean(toValue(options.pending)),
    (pending) => {
      if (pending) start();
      else stop();
    },
    { immediate: true },
  );

  onScopeDispose(stop);
}
