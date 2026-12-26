import {
  utf8ByteLength,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";
import type { ModerationLexiconTerm, ModerationWarningSource } from "./message-client";

/**
 * Hard bound shared with the message-server send contract for the transient
 * `moderationText` request field. The text is never persisted, logged, or
 * echoed by the service; it is used only to match the live lexicon.
 */
export const MESSAGE_MODERATION_TEXT_MAX_BYTES = 65_536;
export const MESSAGE_MODERATION_MAX_LEXICON_TERMS = 5_000;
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
 * Parse the admin lexicon editor's JSON array. This checks shape and local
 * bounds only; the message service owns term normalization and validation.
 */
export function parseModerationLexiconJson(raw: string): ModerationLexiconTerm[] | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > MESSAGE_MODERATION_MAX_LEXICON_TERMS) {
    return null;
  }
  const terms: ModerationLexiconTerm[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const keys = Object.keys(item);
    if (keys.length !== 2 || !keys.includes("term") || !keys.includes("action")) return null;
    const term = (item as { term?: unknown }).term;
    const action = (item as { action?: unknown }).action;
    if (typeof term !== "string" || (action !== "warn" && action !== "block")) return null;
    terms.push({ term, action });
  }
  return terms;
}

/** Format lexicon terms for the admin editor, preserving service order. */
export function formatModerationLexiconJson(
  terms: readonly ModerationLexiconTerm[],
): string {
  return JSON.stringify(
    terms.map(({ term, action }) => ({ term, action })),
    null,
    2,
  );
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

export function moderationWarningSourceLabel(source: ModerationWarningSource): string {
  return source === "admin" ? "Admin" : "Sensitive word";
}
