import { ApiError } from "./api";
import { mediaServiceErrorMessage } from "@/lib/media-action-errors";

export function apiErrorCode(error: unknown): string | null {
  return error instanceof ApiError ? error.code : null;
}

/** Map a BFF error envelope/code to the stable media copy or a fallback. */
export function mediaActionErrorText(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    const mapped = mediaServiceErrorMessage({ status: error.status, code: error.code }, "");
    if (mapped.length > 0) return mapped;
    if (error.code && /[\s.]/.test(error.code)) return error.code;
  }
  return fallback;
}
