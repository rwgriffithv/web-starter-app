import type { MediaActionResult } from "./media-admin-types";
import { MediaServiceError, mediaServiceErrorCode } from "./media-client";
import { logServerFailure } from "./observability";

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

/** User-facing messages for stable media-service error codes. */
export function mediaServiceErrorMessage(error: MediaServiceError, fallback: string): string {
  const code = mediaServiceErrorCode(error);
  switch (code) {
    case "invalid_tag_name":
      return "Tag names must be 1–64 characters with no control or line separator characters.";
    case "tag_name_conflict":
      return "A tag with that name already exists.";
    case "tag_not_found":
      return "That tag no longer exists.";
    case "invalid_tag_id":
      return "One of the selected tags is invalid or no longer available.";
    case "invalid_tags":
      return "The tag selection is invalid.";
    case "too_many_tags":
      return "A reference can have at most 32 tags.";
    case "invalid_query":
      return "Enter a search query of at most 128 characters without control characters.";
    case "invalid_visibility":
      return "Invalid media visibility.";
    case "invalid_kind":
      return "Invalid media kind.";
    case "reference_not_found":
      return "That library item no longer exists.";
    case "asset_not_found":
      return "That media asset no longer exists.";
    case "asset_already_referenced":
    case "asset_referenced":
      return "That media asset is already referenced.";
    case "invalid_asset":
      return "The media asset does not match this target.";
    case "rate_limited":
      return "The media service is busy. Try again later.";
    default:
      break;
  }
  if (error.status === 0 && !error.timedOut) {
    return "The media service is unavailable. Try again shortly.";
  }
  if (error.status === 413) return "The file is too large.";
  if (error.status === 429) return "The media service is busy. Try again later.";
  if (error.status === 507) return "Media storage is full.";
  return fallback;
}

/** Log only safe metadata; never user content, query strings, or raw bodies. */
export function logMediaActionFailure(operation: string, error: unknown): void {
  if (error instanceof MediaServiceError) {
    const detail = error.timedOut
      ? "media service timeout"
      : `media service request failed (${error.status})`;
    logServerFailure(operation, new Error(detail));
    return;
  }
  const name = error instanceof Error && error.name ? error.name : "error";
  logServerFailure(operation, new Error(name));
}

/**
 * Map an unexpected/expected service failure to a structured action result.
 * Expected validation/conflict/rate-limit failures return stable messages
 * without server-failure logs; timeouts return the ambiguous-write message.
 */
export function mediaActionFailure<T = undefined>(
  operation: string,
  error: unknown,
  fallback: string,
  timeoutMessage: string = MEDIA_AMBIGUOUS_TIMEOUT,
): MediaActionResult<T> {
  if (error instanceof MediaServiceError) {
    if (error.timedOut) return { success: false, error: timeoutMessage };
    const code = mediaServiceErrorCode(error);
    if (error.status === 0) {
      logMediaActionFailure(operation, error);
      return { success: false, error: "The media service is unavailable. Try again shortly." };
    }
    if (code !== null && EXPECTED_ERROR_CODES.has(code)) {
      return { success: false, error: mediaServiceErrorMessage(error, fallback) };
    }
    if (error.status === 429) {
      return { success: false, error: "The media service is busy. Try again later." };
    }
    logMediaActionFailure(operation, error);
    return { success: false, error: mediaServiceErrorMessage(error, fallback) };
  }
  logMediaActionFailure(operation, error);
  return { success: false, error: fallback };
}
