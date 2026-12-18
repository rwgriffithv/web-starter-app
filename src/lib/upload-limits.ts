interface Window {
  count: number;
  resetAt: number;
}

export interface UploadLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

const windows = new Map<string, Window>();
const MAX_ENTRIES = 10_000;

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** App-side browser upload concurrency for the library page (per page/tab). */
export const DEFAULT_UPLOAD_MAX_PARALLEL = 3;

export function uploadMaxParallel(): number {
  return positiveInt(process.env.MEDIA_UPLOAD_MAX_PARALLEL, DEFAULT_UPLOAD_MAX_PARALLEL);
}

// Per-user cap on minted upload capabilities, independent of the media server's
// per-IP limits (which see every request as the app's single IP).
export function checkUploadCapabilityLimit(userSub: string, now = Date.now()): UploadLimitResult {
  const limit = positiveInt(process.env.MEDIA_UPLOAD_CAPABILITIES_PER_USER, 10);
  const windowMs = positiveInt(process.env.MEDIA_UPLOAD_WINDOW_MS, 60_000);

  if (windows.size >= MAX_ENTRIES) {
    for (const [key, entry] of windows) {
      if (entry.resetAt <= now) windows.delete(key);
    }
    while (windows.size >= MAX_ENTRIES) {
      // Never evict the caller's own window: that would silently reset their
      // limit. There is always another key while the map is above its cap.
      let evicted = false;
      for (const key of windows.keys()) {
        if (key === userSub) continue;
        windows.delete(key);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  const existing = windows.get(userSub);
  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowMs;
    windows.set(userSub, { count: 1, resetAt });
    return { allowed: true, limit, remaining: limit - 1, retryAfterSeconds: 0 };
  }

  existing.count += 1;
  const allowed = existing.count <= limit;
  return {
    allowed,
    limit,
    remaining: Math.max(limit - existing.count, 0),
    retryAfterSeconds: allowed ? 0 : Math.max(Math.ceil((existing.resetAt - now) / 1000), 1),
  };
}
