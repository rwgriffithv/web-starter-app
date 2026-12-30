import type { MediaActionResult } from "./media-admin-types";

export const MEDIA_AMBIGUOUS_TIMEOUT =
  "The media service timed out. The change may have been applied; refresh to check.";

const EXPECTED_ERROR_CODES = new Set([
  "invalid_tag_name",
  "tag_name_conflict",
  "invalid_tag_id",
  "invalid_tags",
  "too_many_tags",
  "invalid_query",
  "invalid_visibility",
  "invalid_kind",
  "invalid_namespace",
  "invalid_prefix",
  "tag_not_found",
  "reference_not_found",
  "asset_not_found",
  "asset_already_referenced",
  "asset_referenced",
  "invalid_asset",
  "rate_limited",
]);

const CODE_MESSAGES: Record<string, string> = {
  invalid_tag_name:
    "Tag names must be 1–64 characters and cannot contain commas, semicolons, control, or line separator characters.",
  tag_name_conflict: "A tag with that name already exists.",
  tag_not_found: "That tag no longer exists.",
  invalid_tag_id: "One of the selected tags is invalid or no longer available.",
  invalid_tags: "The tag selection is invalid.",
  too_many_tags: "A reference can have at most 32 tags.",
  invalid_query: "Enter a search query of at most 128 characters without control characters.",
  invalid_visibility: "Invalid media visibility.",
  invalid_kind: "Invalid media kind.",
  reference_not_found: "That library item no longer exists.",
  asset_not_found: "That media asset no longer exists.",
  asset_already_referenced: "That media asset is already referenced.",
  asset_referenced: "That media asset is already referenced.",
  invalid_asset: "The media asset does not match this target.",
  rate_limited: "The media service is busy. Try again later.",
};

export interface MediaServiceFailure {
  status?: number;
  code?: string | null;
  timedOut?: boolean;
}

/** User-facing message for stable media-service/BFF error codes. */
export function mediaServiceErrorMessage(failure: MediaServiceFailure, fallback: string): string {
  const code = failure.code ?? null;
  if (code !== null && CODE_MESSAGES[code]) return CODE_MESSAGES[code]!;
  if (failure.timedOut) return MEDIA_AMBIGUOUS_TIMEOUT;
  if (failure.status === 413) return "The file is too large.";
  if (failure.status === 429) return "The media service is busy. Try again later.";
  if (failure.status === 507) return "Media storage is full.";
  if (failure.status === 0) return "The media service is unavailable. Try again shortly.";
  return fallback;
}

export function isExpectedMediaErrorCode(code: string | null | undefined): boolean {
  return code !== null && code !== undefined && EXPECTED_ERROR_CODES.has(code);
}

/**
 * Client-safe mapping for unexpected/expected failures. Kept for parity with
 * the former action helper; browser callers pass error information, never raw
 * service bodies.
 */
export function mediaActionFailure<T = undefined>(
  _operation: string,
  failure: MediaServiceFailure,
  fallback: string,
  timeoutMessage: string = MEDIA_AMBIGUOUS_TIMEOUT,
): MediaActionResult<T> {
  if (failure.timedOut) return { success: false, error: timeoutMessage };
  return { success: false, error: mediaServiceErrorMessage(failure, fallback) };
}
