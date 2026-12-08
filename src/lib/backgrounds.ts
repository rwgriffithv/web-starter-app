import {
  deleteMediaReference,
  getMediaReference,
  mediaReferenceNamespace,
  putMediaReference,
  signMediaUrl,
  type VariantConfig,
} from "./media-client";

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
    const { ref } = await getMediaReference(mediaReferenceNamespace(), key);
    if (!MEDIA_ID_PATTERN.test(ref.assetId)) return null;
    const payload = parseBackgroundPayload(ref.payload);
    if (!payload) return null;
    return { mediaId: ref.assetId, ...payload };
  } catch {
    // A missing reference, unavailable service, or malformed payload all mean
    // "no background": pages must still render.
    return null;
  }
}

// Setting a background replaces the reference atomically. Setting null removes
// it; the media service unreferences the asset and retention takes over.
export async function setBackground(key: string, value: BackgroundMedia | null): Promise<void> {
  const namespace = mediaReferenceNamespace();
  if (value === null) {
    await deleteMediaReference(namespace, key);
    return;
  }
  await putMediaReference(namespace, key, value.mediaId, {
    file: value.file,
    kind: value.kind,
    mime: value.mime,
  });
}

// Backgrounds prefer the largest derivative at or below the display width.
export function pickImageVariantFile(variants: VariantConfig[]): string | null {
  if (variants.length === 0) return null;
  const sorted = [...variants].sort((a, b) => a.width - b.width);
  const within = sorted.filter((variant) => variant.width <= 1920);
  const chosen = within.length > 0 ? within[within.length - 1] : sorted[0];
  return chosen ? `${chosen.name}.webp` : null;
}

export async function privateBackgroundUrl(media: BackgroundMedia | null): Promise<string | null> {
  if (!media) return null;
  try {
    const signed = await signMediaUrl(media.mediaId, media.file);
    return signed.url;
  } catch {
    return null;
  }
}
