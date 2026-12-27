import {
  utf8ByteLength,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";

/**
 * Hard bound shared with the message-server send contract for the transient
 * `moderationText` request field. The text is never persisted, logged, or
 * echoed by the service; it is used only to match the live lexicon.
 */
export const MESSAGE_MODERATION_TEXT_MAX_BYTES = 65_536;
export const MESSAGE_MODERATION_MAX_LEXICON_TERMS = 5_000;
export const MESSAGE_MODERATION_DIRECTORY_PAGE_SIZE = 20;
export const MESSAGE_MODERATION_MAX_DIRECTORY_LIMIT = 100;
export const MESSAGE_MODERATION_MAX_DIRECTORY_AUTH_SUBS = 100;
export const MESSAGE_MODERATION_MAX_DIRECTORY_OFFSET = 1_000_000;
export const MESSAGE_MODERATION_MAX_DIRECTORY_MIN_WARNINGS = 1_000_000;
export const MESSAGE_MODERATION_MAX_REASON_BYTES = 256;
export const MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS = 315_360_000;
export const MESSAGE_MODERATION_MAX_SUMMARIES = 100;
export const MESSAGE_MODERATION_MAX_EVENT_PAGE = 100;

function collectDataStrings(value: unknown, parts: string[]): void {
  if (typeof value === "string") {
    parts.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectDataStrings(item, parts);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      collectDataStrings(record[key], parts);
    }
  }
}

/**
 * Extract the user-authored searchable text from a validated structured
 * payload: `subject`, `body`, and every string value found recursively in
 * `data`, joined deterministically with line breaks. The message service
 * owns matching and enforcement; this helper only performs the parent-side
 * extraction for app-readable (`plaintext` / `managed`) sends.
 */
export function moderationTextForPayload(payload: MessageStructuredPayload): string {
  const parts: string[] = [payload.subject, payload.body];
  if (payload.data !== undefined) {
    collectDataStrings(payload.data, parts);
  }
  return parts.join("\n");
}

/** Validate the transient `moderationText` request field bounds. */
export function isModerationText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    utf8ByteLength(value) <= MESSAGE_MODERATION_TEXT_MAX_BYTES
  );
}

/**
 * Parse the admin block-word list textarea: one term per line (LF, CRLF, or
 * CR), trimmed with blank lines ignored. Shape and the local count bound only;
 * the message service owns term normalization, duplicate checks, and validation.
 */
export function parseModerationBlockList(raw: string): string[] | null {
  if (typeof raw !== "string") return null;
  const terms: string[] = [];
  for (const line of raw.split(/\r\n|\r|\n/)) {
    const term = line.trim();
    if (term === "") continue;
    terms.push(term);
    if (terms.length > MESSAGE_MODERATION_MAX_LEXICON_TERMS) return null;
  }
  return terms;
}

/** Format the block-word list for the admin editor, preserving service order. */
export function formatModerationBlockList(terms: readonly string[]): string {
  return terms.join("\n");
}

/**
 * Validate an admin warning/ban reason locally (1-256 trimmed UTF-8 bytes, no
 * control characters) and return the trimmed value. The service repeats the
 * same validation authoritatively.
 */
export function parseModerationReasonInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (utf8ByteLength(trimmed) > MESSAGE_MODERATION_MAX_REASON_BYTES) return null;
  if (/\p{Cc}/u.test(trimmed)) return null;
  return trimmed;
}

/** Parse a strict positive integer messaging-ban duration in seconds. */
export function parseModerationBanDurationInput(raw: string): number | null {
  if (typeof raw !== "string" || !/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS
  ) {
    return null;
  }
  return value;
}

export function moderationWarningSelfError(
  actorSub: string,
  targetSub: string,
): string | null {
  if (actorSub === targetSub) {
    return "You cannot issue a messaging moderation warning to your own account.";
  }
  return null;
}

export function moderationBanSelfError(actorSub: string, targetSub: string): string | null {
  if (actorSub === targetSub) return "You cannot ban your own account from messaging.";
  return null;
}
