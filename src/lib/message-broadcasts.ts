import { isRecord } from "./guards";
import { getSiteConfig, setSiteConfig } from "./site-config";
import { deriveBroadcastLabel, isBroadcastId, isBroadcastLabel } from "./message-groups";

export { isBroadcastId };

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

export interface MessageBroadcastRecord {
  broadcastId: string;
  label: string;
  groupId?: string;
  status: MessageBroadcastStatus;
  authOffset: number;
  eligibleCount: number;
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

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= 512);
}

function parseRecord(value: unknown): MessageBroadcastRecord | null {
  if (!isRecord(value)) return null;
  if (typeof value.broadcastId !== "string" || !isBroadcastId(value.broadcastId)) return null;
  if (typeof value.label !== "string" || !isBroadcastLabel(value.label)) return null;
  if (
    value.groupId !== undefined &&
    (typeof value.groupId !== "string" || value.groupId.length === 0 || value.groupId.length > 128)
  ) {
    return null;
  }
  if (
    typeof value.status !== "string" ||
    !MESSAGE_BROADCAST_STATUSES.includes(value.status as MessageBroadcastStatus)
  ) {
    return null;
  }
  if (
    !isNonNegativeInteger(value.authOffset) ||
    !isNonNegativeInteger(value.eligibleCount) ||
    (value.authTotal !== undefined && !isNonNegativeInteger(value.authTotal)) ||
    !isNonNegativeInteger(value.createdAt) ||
    !isNonNegativeInteger(value.updatedAt)
  ) {
    return null;
  }
  if (
    value.messageId !== undefined &&
    (typeof value.messageId !== "string" || value.messageId.length === 0 || value.messageId.length > 128)
  ) {
    return null;
  }
  if (!optionalString(value.lastError)) return null;
  return {
    broadcastId: value.broadcastId,
    label: value.label,
    ...(value.groupId === undefined ? {} : { groupId: value.groupId }),
    status: value.status as MessageBroadcastStatus,
    authOffset: value.authOffset,
    eligibleCount: value.eligibleCount,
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
  nowSeconds: number,
): MessageBroadcastRecord {
  if (!isBroadcastId(broadcastId)) {
    throw new Error("invalid broadcast id");
  }
  return {
    broadcastId,
    label: deriveBroadcastLabel(broadcastId),
    status: "scanning",
    authOffset: 0,
    eligibleCount: 0,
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
  patch: Partial<Omit<MessageBroadcastRecord, "broadcastId" | "label" | "createdAt">>,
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
  const updated: MessageBroadcastRecord = {
    ...current,
    ...patch,
    broadcastId: current.broadcastId,
    label: current.label,
    createdAt: current.createdAt,
    updatedAt: nowSeconds,
  };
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

/** Validate the pageLimit/window bounds derived from runtime settings. */
export function broadcastPageLimit(maxGroupBatchRecipients: number): number {
  return Math.max(1, Math.min(200, maxGroupBatchRecipients));
}

/** Split one scanned window's eligible subs into bounded idempotent batches. */
export function splitMembershipBatches(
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
