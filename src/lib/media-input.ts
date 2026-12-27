import {
  MEDIA_MAX_QUERY_CODE_POINTS,
  MEDIA_MAX_REFERENCE_TAGS,
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_TAG_ID_PATTERN,
  type MediaPickerTarget,
} from "./media-admin-types";
import { MEDIA_KINDS, type MediaKind, type MediaVisibility } from "./media-manifest";

export type ParsedTagIds =
  | { ok: true; tagIds: string[] }
  | { ok: false; code: "invalid_tags" | "invalid_tag_id" | "too_many_tags" };

export function isValidTagId(value: unknown): value is string {
  return typeof value === "string" && MEDIA_TAG_ID_PATTERN.test(value);
}

/**
 * Validate and deduplicate a tag-id array with the same ordering as the media
 * service's request contract: shape, format, then distinct-count limit.
 */
export function parseTagIdList(
  value: unknown,
  options: { required?: boolean } = {},
): ParsedTagIds {
  if (value === undefined && !options.required) {
    return { ok: true, tagIds: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false, code: "invalid_tags" };
  }
  for (const item of value) {
    if (typeof item !== "string") return { ok: false, code: "invalid_tags" };
  }
  const distinct: string[] = [];
  const seen = new Set<string>();
  for (const item of value as string[]) {
    if (!MEDIA_TAG_ID_PATTERN.test(item)) {
      return { ok: false, code: "invalid_tag_id" };
    }
    if (seen.has(item)) continue;
    seen.add(item);
    distinct.push(item);
  }
  if (distinct.length > MEDIA_MAX_REFERENCE_TAGS) {
    return { ok: false, code: "too_many_tags" };
  }
  return { ok: true, tagIds: distinct };
}

export type ParsedSearchQuery =
  | { ok: true; value?: string }
  | { ok: false; code: "invalid_query" };

/**
 * Bound a search query before it crosses the service boundary. Normalization
 * and validation stay owned by the media service; the parent only rejects a
 * non-string or over-limit raw value and leaves whitespace/controls to it.
 */
export function parseSearchQuery(value: unknown): ParsedSearchQuery {
  if (value === undefined) return { ok: true };
  if (typeof value !== "string") return { ok: false, code: "invalid_query" };
  if (Array.from(value).length > MEDIA_MAX_QUERY_CODE_POINTS) {
    return { ok: false, code: "invalid_query" };
  }
  if (value === "") return { ok: true };
  return { ok: true, value };
}

export function parseLimitOption(
  value: unknown,
  fallback: number,
  max: number,
): number | null {
  if (value === undefined) return Math.min(fallback, max);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) return null;
  return Math.min(value, max);
}

const MAX_MEDIA_OFFSET = 2_147_483_647;

export function parseOffsetOption(value: unknown): number | null {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return Math.min(value, MAX_MEDIA_OFFSET);
}

export function parseVisibilityOption(value: unknown): MediaVisibility | null {
  return value === "public" || value === "private" ? value : null;
}

export function parsePickerTargetOption(value: unknown): MediaPickerTarget | null {
  return value === "home" || value === "admin" ? value : null;
}

/**
 * Validate a picker kind filter. Omitted means every kind allowed for the
 * picker target; a present empty, invalid, or disallowed list is rejected.
 */
export function parsePickerKindsOption(value: unknown): MediaKind[] | null {
  if (value === undefined) return [...MEDIA_PICKER_ALLOWED_KINDS];
  if (!Array.isArray(value) || value.length === 0) return null;
  const kinds: MediaKind[] = [];
  const seen = new Set<MediaKind>();
  for (const item of value) {
    if (typeof item !== "string") return null;
    if (!MEDIA_KINDS.includes(item as MediaKind)) return null;
    if (!MEDIA_PICKER_ALLOWED_KINDS.includes(item as MediaKind)) return null;
    const kind = item as MediaKind;
    if (seen.has(kind)) continue;
    seen.add(kind);
    kinds.push(kind);
  }
  return kinds.length > 0 ? kinds : null;
}
