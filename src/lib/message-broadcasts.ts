import { randomUUID } from "node:crypto";
import { isRecord } from "./guards";
import { getSiteConfig, setSiteConfig } from "./site-config";

export function isBroadcastId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export function newBroadcastId(): string {
  return randomUUID();
}

export const MESSAGE_BROADCASTS_CONFIG_KEY = "message_broadcasts";
export const MESSAGE_BROADCAST_MAX_RECORDS = 50;
export const MESSAGE_BROADCAST_RETENTION_DAYS = 90;
export const MESSAGE_BROADCAST_MAX_WINDOW_PAGES = 10;

export type MessageBroadcastStatus =
  | "scanning"
  | "sent"
  | "no_recipients"
  | "stopped"
  | "abandoned";

export const MESSAGE_BROADCAST_STATUSES: readonly MessageBroadcastStatus[] = [
  "scanning",
  "sent",
  "no_recipients",
  "stopped",
  "abandoned",
];

export const MESSAGE_BROADCAST_TERMINAL_NON_SENT_STATUSES = [
  "stopped",
  "no_recipients",
  "abandoned",
] as const;

export interface MessageBroadcastRecord {
  broadcastId: string;
  status: MessageBroadcastStatus;
  /** One-shot explicit audience resource; retained until cleanup succeeds/404. */
  audienceId?: string;
  /**
   * Initiating admin's auth sub. It is both the scan-time exclusion entry and
   * the broadcast record's owner identity for resume/abandon/cleanup.
   */
  excludeAuthSub: string;
  authOffset: number;
  eligibleCount: number;
  /** Unique entries last reported by the service for this audience. */
  entryCount: number;
  /**
   * Auth user count seen by the scan. A change between windows means offset
   * pagination could skip an account, so the record stops instead of sending
   * an incomplete broadcast.
   */
  authTotal?: number;
  messageId?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export const MESSAGE_BROADCAST_TERMINAL_STATUSES: readonly MessageBroadcastStatus[] = [
  "sent",
  "no_recipients",
  "stopped",
  "abandoned",
];

const RECORD_KEYS = new Set([
  "broadcastId",
  "status",
  "audienceId",
  "excludeAuthSub",
  "authOffset",
  "eligibleCount",
  "entryCount",
  "authTotal",
  "messageId",
  "lastError",
  "createdAt",
  "updatedAt",
]);

const OPCODE_ID_PATTERN = /^[^\s\u0000-\u001f\u007f]{1,128}$/;

function isOpaqueId(value: unknown): value is string {
  return typeof value === "string" && OPCODE_ID_PATTERN.test(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= 512);
}

function isBroadcastStatus(value: unknown): value is MessageBroadcastStatus {
  return (
    typeof value === "string" &&
    MESSAGE_BROADCAST_STATUSES.includes(value as MessageBroadcastStatus)
  );
}

function parseRecord(value: unknown): MessageBroadcastRecord | null {
  if (!isRecord(value)) return null;
  if (!Object.keys(value).every((key) => RECORD_KEYS.has(key))) return null;
  if (!isBroadcastId(value.broadcastId as string)) return null;
  if (!isBroadcastStatus(value.status)) return null;
  if (!isOpaqueId(value.excludeAuthSub)) return null;
  if (
    value.audienceId !== undefined &&
    !isOpaqueId(value.audienceId)
  ) {
    return null;
  }
  if (
    !isNonNegativeInteger(value.authOffset) ||
    !isNonNegativeInteger(value.eligibleCount) ||
    !isNonNegativeInteger(value.entryCount) ||
    (value.authTotal !== undefined && !isNonNegativeInteger(value.authTotal)) ||
    !isNonNegativeInteger(value.createdAt) ||
    !isNonNegativeInteger(value.updatedAt)
  ) {
    return null;
  }
  if (value.messageId !== undefined && !isOpaqueId(value.messageId)) return null;
  if (!optionalString(value.lastError)) return null;
  return {
    broadcastId: value.broadcastId as string,
    status: value.status,
    ...(value.audienceId === undefined ? {} : { audienceId: value.audienceId }),
    excludeAuthSub: value.excludeAuthSub,
    authOffset: value.authOffset,
    eligibleCount: value.eligibleCount,
    entryCount: value.entryCount,
    ...(value.authTotal === undefined ? {} : { authTotal: value.authTotal }),
    ...(value.messageId === undefined ? {} : { messageId: value.messageId }),
    ...(value.lastError === undefined ? {} : { lastError: value.lastError }),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function isTerminalBroadcastStatus(status: MessageBroadcastStatus): boolean {
  return MESSAGE_BROADCAST_TERMINAL_STATUSES.includes(status);
}

/** The initiating admin (stored as excludeAuthSub) is the sole record owner. */
export function isBroadcastRecordOwner(
  record: Pick<MessageBroadcastRecord, "excludeAuthSub">,
  authSub: string,
): boolean {
  return record.excludeAuthSub === authSub;
}

export function isTerminalNonSentBroadcastStatus(status: MessageBroadcastStatus): boolean {
  return (MESSAGE_BROADCAST_TERMINAL_NON_SENT_STATUSES as readonly string[]).includes(status);
}

/** Bound stored records to the latest 50 within the 90-day operational window. */
export function pruneBroadcastRecords(
  records: MessageBroadcastRecord[],
  nowSeconds: number,
): MessageBroadcastRecord[] {
  const cutoff = nowSeconds - MESSAGE_BROADCAST_RETENTION_DAYS * 86_400;
  return records
    .filter((record) => record.updatedAt >= cutoff || record.createdAt >= cutoff)
    .sort((left, right) =>
      right.createdAt === left.createdAt
        ? right.broadcastId.localeCompare(left.broadcastId)
        : right.createdAt - left.createdAt,
    )
    .slice(0, MESSAGE_BROADCAST_MAX_RECORDS);
}

/** Read the bounded operational list; corrupt or oversized data reads empty. */
export function readBroadcastRecords(nowSeconds: number = Math.floor(Date.now() / 1000)): MessageBroadcastRecord[] {
  const raw = getSiteConfig(MESSAGE_BROADCASTS_CONFIG_KEY);
  if (!raw || raw.length > 256 * 1024) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length > MESSAGE_BROADCAST_MAX_RECORDS * 2) return [];
  const records: MessageBroadcastRecord[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const record = parseRecord(item);
    if (!record || seen.has(record.broadcastId)) continue;
    seen.add(record.broadcastId);
    records.push(record);
  }
  return pruneBroadcastRecords(records, nowSeconds);
}

function writeBroadcastRecords(
  records: MessageBroadcastRecord[],
  nowSeconds: number = Math.floor(Date.now() / 1000),
): MessageBroadcastRecord[] {
  const bounded = pruneBroadcastRecords(records, nowSeconds);
  setSiteConfig(MESSAGE_BROADCASTS_CONFIG_KEY, JSON.stringify(bounded));
  return bounded;
}

export function findBroadcastRecord(
  broadcastId: string,
  records: MessageBroadcastRecord[] = readBroadcastRecords(),
): MessageBroadcastRecord | null {
  if (!isBroadcastId(broadcastId)) return null;
  return records.find((record) => record.broadcastId === broadcastId) ?? null;
}

export function newBroadcastRecord(
  broadcastId: string,
  excludeAuthSub: string,
  nowSeconds: number,
): MessageBroadcastRecord {
  if (!isBroadcastId(broadcastId)) {
    throw new Error("invalid broadcast id");
  }
  if (!isOpaqueId(excludeAuthSub)) {
    throw new Error("invalid broadcast exclude auth sub");
  }
  return {
    broadcastId,
    status: "scanning",
    excludeAuthSub,
    authOffset: 0,
    eligibleCount: 0,
    entryCount: 0,
    createdAt: nowSeconds,
    updatedAt: nowSeconds,
  };
}

export function saveBroadcastRecord(
  record: MessageBroadcastRecord,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): MessageBroadcastRecord[] {
  const validated = parseRecord(record);
  if (!validated) throw new Error("invalid broadcast record");
  const existing = readBroadcastRecords(nowSeconds).filter(
    (item) => item.broadcastId !== validated.broadcastId,
  );
  return writeBroadcastRecords([...existing, validated], nowSeconds);
}

export type BroadcastRecordPatch = Partial<
  Omit<
    MessageBroadcastRecord,
    "broadcastId" | "excludeAuthSub" | "createdAt" | "audienceId" | "messageId" | "lastError"
  >
> & {
  /** null clears the stored audience reference. */
  audienceId?: string | null;
  /** null clears the stored sent-message link. */
  messageId?: string | null;
  /** null clears the stored error text. */
  lastError?: string | null;
};

export interface BroadcastUpdateGuard {
  /**
   * Abort with null unless the stored record is still in one of these states.
   * The read-check-write runs synchronously, so it is atomic within the server
   * process and a terminal state cannot be overwritten by a stale tab.
   */
  allowedStatuses?: MessageBroadcastStatus[];
}

export function updateBroadcastRecord(
  broadcastId: string,
  patch: BroadcastRecordPatch,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  guard: BroadcastUpdateGuard = {},
): MessageBroadcastRecord | null {
  const records = readBroadcastRecords(nowSeconds);
  const current = findBroadcastRecord(broadcastId, records);
  if (!current) return null;
  if (
    guard.allowedStatuses !== undefined &&
    !guard.allowedStatuses.includes(current.status)
  ) {
    return null;
  }
  const { audienceId, messageId, lastError, ...rest } = patch;
  const updated: MessageBroadcastRecord = {
    ...current,
    ...rest,
    broadcastId: current.broadcastId,
    excludeAuthSub: current.excludeAuthSub,
    createdAt: current.createdAt,
    updatedAt: nowSeconds,
  };
  if (audienceId !== undefined) {
    if (audienceId === null) {
      delete updated.audienceId;
    } else {
      updated.audienceId = audienceId;
    }
  }
  if (messageId !== undefined) {
    if (messageId === null) {
      delete updated.messageId;
    } else {
      updated.messageId = messageId;
    }
  }
  if (lastError !== undefined) {
    if (lastError === null) {
      delete updated.lastError;
    } else {
      updated.lastError = lastError;
    }
  }
  const validated = parseRecord(updated);
  if (!validated) throw new Error("invalid broadcast record update");
  writeBroadcastRecords(
    [...records.filter((item) => item.broadcastId !== broadcastId), validated],
    nowSeconds,
  );
  return validated;
}

export function broadcastIdempotencyKey(broadcastId: string): string {
  return `broadcast:${broadcastId}`;
}

export function broadcastAudienceClientKey(broadcastId: string): string {
  return broadcastIdempotencyKey(broadcastId);
}

/** Validate the pageLimit/window bounds derived from runtime settings. */
export function broadcastPageLimit(maxGroupBatchRecipients: number): number {
  return Math.max(1, Math.min(200, maxGroupBatchRecipients));
}

/** Split one scanned window's eligible subs into bounded idempotent batches. */
export function splitAudienceBatches(
  subs: readonly string[],
  maxBatchRecipients: number,
): string[][] {
  const size = Math.max(1, Math.min(10_000, Math.floor(maxBatchRecipients)));
  const batches: string[][] = [];
  for (let index = 0; index < subs.length; index += size) {
    batches.push(subs.slice(index, index + size));
  }
  return batches;
}

/** A short/empty auth page completes the scan window. */
export function isShortAuthPage(itemCount: number, pageLimit: number): boolean {
  return itemCount < Math.max(1, Math.min(200, pageLimit));
}

export function truncateBroadcastError(message: string): string {
  return message.length <= 512 ? message : `${message.slice(0, 509)}...`;
}

export function broadcastTerminalReason(record: MessageBroadcastRecord): string | null {
  switch (record.status) {
    case "sent":
      return "This broadcast was already sent and cannot send again.";
    case "no_recipients":
      return "This broadcast found no eligible recipients.";
    case "stopped":
      return (
        "This broadcast stopped and cannot resume; start a new broadcast to send again." +
        (record.lastError ? ` (${record.lastError})` : "")
      );
    case "abandoned":
      return "This broadcast was abandoned; start a new broadcast to send again.";
    case "scanning":
      return null;
  }
}
