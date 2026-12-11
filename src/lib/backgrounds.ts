import {
  deleteMediaReference,
  getMediaReference,
  MEDIA_READ_TIMEOUT_MS,
  MediaServiceError,
  mediaReferenceNamespace,
  publicMediaUrl,
  putMediaReference,
  signMediaUrl,
  type VariantConfig,
} from "./media-client";
import { logServerFailure } from "./observability";

export type BackgroundKind = "image" | "video";

// Backgrounds are an app concept. The media service stores a reference whose
// payload happens to carry display metadata; it never knows what a background
// is.
export interface BackgroundPayload {
  file: string;
  kind: BackgroundKind;
  mime: string;
}

export interface BackgroundMedia extends BackgroundPayload {
  mediaId: string;
}

export const HOME_BACKGROUND_KEY = "home_background";
export const ADMIN_BACKGROUND_KEY = "admin_background";

// The media service extracts this derivative from every accepted video at
// ingest. Images do not have one.
export const POSTER_FILE = "poster.webp";

const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;

// Validates the opaque payload this app chose to attach to a reference.
export function parseBackgroundPayload(value: unknown): BackgroundPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const parsed = value as Partial<BackgroundPayload>;
  if (
    typeof parsed.file === "string" &&
    parsed.file.length > 0 &&
    (parsed.kind === "image" || parsed.kind === "video") &&
    typeof parsed.mime === "string"
  ) {
    return { file: parsed.file, kind: parsed.kind, mime: parsed.mime };
  }
  return null;
}

export async function getBackground(key: string): Promise<BackgroundMedia | null> {
  try {
    const { ref } = await getMediaReference(mediaReferenceNamespace(), key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    if (!MEDIA_ID_PATTERN.test(ref.assetId)) {
      logServerFailure("background reference", new Error(`invalid asset id for "${key}"`));
      return null;
    }
    const payload = parseBackgroundPayload(ref.payload);
    if (!payload) {
      logServerFailure("background reference", new Error(`invalid payload for "${key}"`));
      return null;
    }
    return { mediaId: ref.assetId, ...payload };
  } catch (error) {
    // A missing reference or unavailable service means "no background": pages
    // must still render. A 404 is the normal empty state; keep one diagnostic
    // signal for real failures.
    if (!(error instanceof MediaServiceError && error.status === 404)) {
      logServerFailure("background read", error);
    }
    return null;
  }
}

function payloadFor(value: BackgroundMedia): BackgroundPayload {
  return { file: value.file, kind: value.kind, mime: value.mime };
}

async function referenceMatches(
  namespace: string,
  key: string,
  value: BackgroundMedia,
): Promise<boolean> {
  try {
    const { ref } = await getMediaReference(namespace, key, {
      timeoutMs: MEDIA_READ_TIMEOUT_MS,
    });
    if (ref.assetId !== value.mediaId) return false;
    const payload = parseBackgroundPayload(ref.payload);
    if (!payload) return false;
    const expected = payloadFor(value);
    return (
      payload.file === expected.file &&
      payload.kind === expected.kind &&
      payload.mime === expected.mime
    );
  } catch {
    // A read that also fails cannot confirm the write.
    return false;
  }
}

async function referenceAbsent(namespace: string, key: string): Promise<boolean> {
  try {
    await getMediaReference(namespace, key, { timeoutMs: MEDIA_READ_TIMEOUT_MS });
    return false;
  } catch (error) {
    return error instanceof MediaServiceError && error.status === 404;
  }
}

// Setting a background replaces the reference atomically. Setting null removes
// it; the media service unreferences the asset and retention takes over.
//
// A timeout is not proof that the write failed. Both branches reconcile with a
// short read so a committed write whose response was lost is reported as
// success instead of prompting a retry.
export async function setBackground(key: string, value: BackgroundMedia | null): Promise<void> {
  const namespace = mediaReferenceNamespace();
  if (value === null) {
    try {
      await deleteMediaReference(namespace, key);
    } catch (error) {
      if (error instanceof MediaServiceError && error.timedOut && (await referenceAbsent(namespace, key))) {
        return;
      }
      throw error;
    }
    return;
  }

  const payload = payloadFor(value);
  try {
    await putMediaReference(namespace, key, value.mediaId, payload);
  } catch (error) {
    if (error instanceof MediaServiceError && error.timedOut && (await referenceMatches(namespace, key, value))) {
      return;
    }
    throw error;
  }
}

// Backgrounds prefer the largest derivative at or below the display width.
export function pickImageVariantFile(variants: VariantConfig[]): string | null {
  if (variants.length === 0) return null;
  const sorted = [...variants].sort((a, b) => a.width - b.width);
  const within = sorted.filter((variant) => variant.width <= 1920);
  const chosen = within.length > 0 ? within[within.length - 1] : sorted[0];
  return chosen ? `${chosen.name}.webp` : null;
}

// Public backgrounds are stable URLs; only videos have a poster derivative.
export function publicPosterUrl(media: BackgroundMedia | null): string | null {
  if (!media || media.kind !== "video") return null;
  return publicMediaUrl(media.mediaId, POSTER_FILE);
}

export interface PrivateBackgroundUrls {
  url: string | null;
  posterUrl: string | null;
}

// Signs the video and its poster independently: a poster failure must not stop
// the video from playing, and a missing media service means no background.
export async function privateBackgroundUrls(
  media: BackgroundMedia | null,
): Promise<PrivateBackgroundUrls> {
  if (!media) return { url: null, posterUrl: null };
  const [video, poster] = await Promise.allSettled([
    signMediaUrl(media.mediaId, media.file, undefined, { timeoutMs: MEDIA_READ_TIMEOUT_MS }),
    media.kind === "video"
      ? signMediaUrl(media.mediaId, POSTER_FILE, undefined, { timeoutMs: MEDIA_READ_TIMEOUT_MS })
      : Promise.resolve(null),
  ]);
  if (video.status === "rejected") {
    logServerFailure("background video signing", video.reason);
  }
  if (poster.status === "rejected") {
    logServerFailure("background poster signing", poster.reason);
  }
  return {
    url: video.status === "fulfilled" ? video.value.url : null,
    posterUrl: poster.status === "fulfilled" && poster.value ? poster.value.url : null,
  };
}
