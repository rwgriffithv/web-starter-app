import { deleteSiteConfig, getSiteConfig, setSiteConfig } from "./site-config";
import { deleteMedia, signMediaUrl, type VariantConfig } from "./media-client";

export type BackgroundKind = "image" | "video";

export interface BackgroundMedia {
  mediaId: string;
  file: string;
  kind: BackgroundKind;
  mime: string;
}

export const HOME_BACKGROUND_KEY = "home_background";
export const ADMIN_BACKGROUND_KEY = "admin_background";

const MEDIA_ID_PATTERN = /^[a-f0-9]{64}$/;

export function parseBackground(value: string | null | undefined): BackgroundMedia | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<BackgroundMedia>;
    if (
      typeof parsed.mediaId === "string" &&
      MEDIA_ID_PATTERN.test(parsed.mediaId) &&
      typeof parsed.file === "string" &&
      parsed.file.length > 0 &&
      (parsed.kind === "image" || parsed.kind === "video") &&
      typeof parsed.mime === "string"
    ) {
      return parsed as BackgroundMedia;
    }
  } catch {
    return null;
  }
  return null;
}

export function getBackground(key: string): BackgroundMedia | null {
  return parseBackground(getSiteConfig(key));
}

function referencedByOtherBackground(key: string, mediaId: string): boolean {
  for (const other of [HOME_BACKGROUND_KEY, ADMIN_BACKGROUND_KEY]) {
    if (other === key) continue;
    if (getBackground(other)?.mediaId === mediaId) return true;
  }
  return false;
}

// Writes the reference, then soft-deletes media that no background references
// anymore. Deletion is never a hard purge: the media service reclaims bytes
// only once no reference remains, after the retention window.
export async function setBackground(key: string, value: BackgroundMedia | null): Promise<void> {
  const previous = getBackground(key);
  if (value === null) {
    deleteSiteConfig(key);
  } else {
    setSiteConfig(key, JSON.stringify(value));
  }
  if (
    previous &&
    previous.mediaId !== value?.mediaId &&
    !referencedByOtherBackground(key, previous.mediaId)
  ) {
    await deleteMedia(previous.mediaId).catch(() => undefined);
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

export async function privateBackgroundUrl(media: BackgroundMedia | null): Promise<string | null> {
  if (!media) return null;
  try {
    const signed = await signMediaUrl(media.mediaId, media.file);
    return signed.url;
  } catch {
    return null;
  }
}
