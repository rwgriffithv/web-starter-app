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
