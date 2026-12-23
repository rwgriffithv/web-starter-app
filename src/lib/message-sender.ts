/**
 * Sender metadata snapshot helpers. Sender display names are internal
 * notification/email metadata (never returned by normal Message APIs) and are
 * sanitized/truncated before being forwarded to the message service.
 */
import {
  MESSAGE_GROUP_DISPLAY_NAME_MAX_BYTES,
  MESSAGE_GROUP_DISPLAY_NAME_MAX_CODE_POINTS,
  MESSAGE_SENDER_DISPLAY_NAME_MAX,
  isWellFormedUnicode,
} from "./message-crypto-protocol";

export const MESSAGE_SENDER_FALLBACK = "Message sender";
export const MESSAGE_AUTOMATED_SENDER_FALLBACK = "Automated service";

/** Reject Cc/Cf/Zl/Zp and other line/paragraph separators. */
export function isVisibleDisplayCodePoint(codePoint: number): boolean {
  if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
  if (codePoint >= 0x2028 && codePoint <= 0x202e) return false;
  if (codePoint >= 0x2066 && codePoint <= 0x2069) return false;
  if (codePoint === 0x061c || codePoint === 0x200b || codePoint === 0xfeff) return false;
  if (codePoint === 0x0085) return false;
  // General Category Cf folded into the common hidden ranges by category-aware
  // Unicode property checks below for the full code point.
  return true;
}

const REJECTED_CATEGORY = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Trim only ASCII spaces (never tabs/newlines), per service rules. */
export function trimAsciiSpaces(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 0x20) end -= 1;
  return value.slice(start, end);
}

export function countCodePoints(value: string): number {
  return [...value].length;
}

export function hasRejectedVisibleChar(value: string): boolean {
  if (!isWellFormedUnicode(value)) return true;
  return REJECTED_CATEGORY.test(trimAsciiSpaces(value));
}

/**
 * Strict human sender snapshot validator. Returns the trimmed valid value or
 * null when missing/invalid/overlong. Never throws on user-provided text.
 */
export function sanitizeSenderDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (!isWellFormedUnicode(value)) return null;
  const trimmed = trimAsciiSpaces(value);
  if (trimmed.length === 0) return null;
  if (REJECTED_CATEGORY.test(trimmed)) return null;
  if (countCodePoints(trimmed) > MESSAGE_SENDER_DISPLAY_NAME_MAX) return null;
  if (new TextEncoder().encode(trimmed).byteLength > MESSAGE_SENDER_DISPLAY_NAME_MAX * 4) {
    return null;
  }
  return trimmed;
}

/** Optional presence-strict action value: omit when unavailable/invalid. */
export function senderDisplayNameForSend(value: unknown): string | undefined {
  const sanitized = sanitizeSenderDisplayName(value);
  return sanitized ?? undefined;
}

/**
 * Sanitize metadata for notification/email rendering: strip CR/LF/control,
 * bidi/format characters, and line separators, fold whitespace, then safely
 * truncate to the requested code-point bound.
 */
export function sanitizeNotificationMetadata(
  value: unknown,
  maxCodePoints: number,
  fallback: string,
): string {
  if (typeof value !== "string" || !isWellFormedUnicode(value)) return fallback;
  const cleaned = value
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) return fallback;
  const points = [...cleaned];
  if (points.length <= maxCodePoints) return cleaned;
  return points.slice(0, maxCodePoints).join("").trim() || fallback;
}

/** Internal metadata preview for sender display snapshot (never raw authSub). */
export function notificationSenderFallback(senderKind: "user" | "service"): string {
  return senderKind === "service" ? MESSAGE_AUTOMATED_SENDER_FALLBACK : MESSAGE_SENDER_FALLBACK;
}

export function senderMetadataForNotification(input: {
  senderDisplayName?: string | null;
  senderKind: "user" | "service";
}): string {
  const fallback = notificationSenderFallback(input.senderKind);
  const sanitized = sanitizeNotificationMetadata(
    input.senderDisplayName,
    MESSAGE_SENDER_DISPLAY_NAME_MAX,
    fallback,
  );
  return sanitized || fallback;
}

/** Validate a required group display name (1–80 code points, <=320 UTF-8 bytes). */
export function validateGroupDisplayName(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Enter a group name." };
  }
  if (!isWellFormedUnicode(raw)) {
    return { ok: false, error: "Group name contains invalid text." };
  }
  const trimmed = trimAsciiSpaces(raw);
  if (trimmed.length === 0) {
    return { ok: false, error: "Enter a group name." };
  }
  if (REJECTED_CATEGORY.test(trimmed)) {
    return { ok: false, error: "Group name cannot contain control or formatting characters." };
  }
  if (countCodePoints(trimmed) > MESSAGE_GROUP_DISPLAY_NAME_MAX_CODE_POINTS) {
    return { ok: false, error: "Group name must be at most 80 characters." };
  }
  if (new TextEncoder().encode(trimmed).byteLength > MESSAGE_GROUP_DISPLAY_NAME_MAX_BYTES) {
    return { ok: false, error: "Group name is too long (maximum 320 UTF-8 bytes)." };
  }
  return { ok: true, value: trimmed };
}

/** Truncate a display name safely to the group title code-point and byte bounds. */
export function truncateGroupDisplayName(value: string): string {
  const cleaned = sanitizeNotificationMetadata(
    value,
    MESSAGE_GROUP_DISPLAY_NAME_MAX_CODE_POINTS,
    "Group",
  );
  const points = [...cleaned];
  let result = "";
  let usedBytes = 0;
  for (const point of points) {
    const bytes = new TextEncoder().encode(point).byteLength;
    if (usedBytes + bytes > MESSAGE_GROUP_DISPLAY_NAME_MAX_BYTES) break;
    result += point;
    usedBytes += bytes;
  }
  const trimmed = trimAsciiSpaces(result);
  return trimmed.length > 0 ? trimmed : "Group";
}

export const DIRECT_CONVERSATION_DEFAULT_NAME = "Direct conversation";

/** Compute the required webapp title for a fresh direct conversation. */
export function defaultDirectGroupDisplayName(
  totalParticipants: number,
  ownerDisplayName?: string | null,
): string {
  const total = Number.isSafeInteger(totalParticipants) && totalParticipants >= 2
    ? totalParticipants
    : 2;
  if (total === 2) return DIRECT_CONVERSATION_DEFAULT_NAME;
  const owner = sanitizeSenderDisplayName(ownerDisplayName ?? null);
  const title = owner !== null
    ? `New Group (${total}) by ${owner}`
    : `New Group (${total})`;
  return truncateGroupDisplayName(title);
}

/**
 * Resolve a submitted direct conversation title. Blank/clear resubmits the
 * computed default (direct-only clear-to-default); otherwise validate bounds.
 */
export function resolveDirectGroupDisplayName(
  raw: unknown,
  input: { totalParticipants: number; ownerDisplayName?: string | null },
): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return {
      ok: true,
      value: defaultDirectGroupDisplayName(input.totalParticipants, input.ownerDisplayName),
    };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Group name is invalid." };
  }
  if (trimAsciiSpaces(raw).length === 0) {
    return {
      ok: true,
      value: defaultDirectGroupDisplayName(input.totalParticipants, input.ownerDisplayName),
    };
  }
  return validateGroupDisplayName(raw);
}
