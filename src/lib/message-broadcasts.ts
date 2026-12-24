import { randomUUID } from "node:crypto";
import { isRecord } from "./guards";
import {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  validateMessageStructuredPayload,
} from "./message-crypto-protocol";
import { getSiteConfig, transactSiteConfig } from "./site-config";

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
export const MESSAGE_BROADCAST_MAX_ACTIVE = 50;
export const MESSAGE_BROADCAST_MAX_BYTES = 16 * 1024 * 1024;
export const MESSAGE_BROADCAST_RETENTION_DAYS = 90;
export const MESSAGE_BROADCAST_MAX_WINDOW_PAGES = 10;
export const MESSAGE_BROADCAST_LAST_ERROR_MAX_CHARS = 512;
export const MESSAGE_BROADCAST_AUTH_CURSOR_MAX_CHARS = 1_024;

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

export const MESSAGE_BROADCAST_TERMINAL_STATUSES: readonly MessageBroadcastStatus[] = [
  "sent",
  "no_recipients",
  "stopped",
  "abandoned",
];

export type MessageBroadcastStorageErrorCode =
  | "unreadable"
  | "oversized"
  | "cap_full"
  | "active_cap";

export class MessageBroadcastStorageError extends Error {
  readonly code: MessageBroadcastStorageErrorCode;

  constructor(code: MessageBroadcastStorageErrorCode, message: string) {
    super(message);
    this.name = "MessageBroadcastStorageError";
    this.code = code;
  }
}

export interface MessageBroadcastRecord {
  broadcastId: string;
  status: MessageBroadcastStatus;
  /** Monotonic revision incremented by every successful CAS mutation. */
  revision: number;
  /** Immutable payload content; changed content uses a new broadcast id. */
  subject: string;
  body: string;
  /** Opaque auth keyset cursor for the next page; absent means start/top. */
  authCursor?: string;
  /** One-shot explicit audience id retained until cleanup succeeds/404. */
  audienceId?: string;
  /**
   * Initiating admin's auth sub: scan exclusion, immutable creator owner, and
   * the sole principal allowed to run/continue/clean the broadcast.
   */
  excludeAuthSub: string;
  eligibleCount: number;
  entryCount: number;
  messageId?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

const RECORD_KEYS = new Set([
  "broadcastId",
  "status",
  "revision",
  "subject",
  "body",
  "authCursor",
  "audienceId",
  "excludeAuthSub",
  "eligibleCount",
  "entryCount",
  "messageId",
  "lastError",
  "createdAt",
  "updatedAt",
]);

const VISIBLE_REF = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;
const AUTH_CURSOR_PATTERN = new RegExp(
  `^[^\\s\\u0000-\\u001f\\u007f-\\u009f]{1,${MESSAGE_BROADCAST_AUTH_CURSOR_MAX_CHARS}}$`,
);

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isVisibleRef(value: unknown): value is string {
  return typeof value === "string" && VISIBLE_REF.test(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isBroadcastStatus(value: unknown): value is MessageBroadcastStatus {
  return (
    typeof value === "string" &&
    MESSAGE_BROADCAST_STATUSES.includes(value as MessageBroadcastStatus)
  );
}

export interface BroadcastContentValidation {
  ok: true;
  subject: string;
  body: string;
}

export type BroadcastContentResult = BroadcastContentValidation | { ok: false; error: string };

/** Validate broadcast composer content with the shared canonical Preset A bounds. */
export function validateBroadcastContent(subject: unknown, body: unknown): BroadcastContentResult {
  if (typeof subject !== "string" || typeof body !== "string") {
    return { ok: false, error: "Enter a subject and message." };
  }
  const subjectBytes = utf8ByteLength(subject);
  if (subjectBytes < 1 || subjectBytes > MESSAGE_SUBJECT_MAX_BYTES) {
    return { ok: false, error: "Subject must be 1–200 UTF-8 bytes." };
  }
  const bodyBytes = utf8ByteLength(body);
  if (bodyBytes < 1 || bodyBytes > MESSAGE_BODY_MAX_BYTES) {
    return { ok: false, error: "Message must be 1–16,384 UTF-8 bytes." };
  }
  try {
    // Validates canonical payload size and Unicode well-formedness.
    validateMessageStructuredPayload({ kind: "demo_note", subject, body });
  } catch (error) {
    if (error instanceof MessageProtocolError) {
      return {
        ok: false,
        error:
          error.code === "payload_too_large"
            ? "Broadcast content exceeds the 65,536-byte payload limit."
            : "Broadcast content contains invalid text or fields.",
      };
    }
    throw error;
  }
  return { ok: true, subject, body };
}

function parseRecord(value: unknown): MessageBroadcastRecord | null {
  if (!isRecord(value)) return null;
  if (!Object.keys(value).every((key) => RECORD_KEYS.has(key))) return null;
  if (typeof value.broadcastId !== "string" || !isBroadcastId(value.broadcastId)) return null;
  if (!isBroadcastStatus(value.status)) return null;
  if (!isPositiveInteger(value.revision)) return null;
  if (typeof value.subject !== "string" || typeof value.body !== "string") return null;
  const content = validateBroadcastContent(value.subject, value.body);
  if (!content.ok) return null;
  if (value.authCursor !== undefined) {
    if (typeof value.authCursor !== "string" || !AUTH_CURSOR_PATTERN.test(value.authCursor)) {
      return null;
    }
  }
  if (value.audienceId !== undefined && !isVisibleRef(value.audienceId)) return null;
  if (!isVisibleRef(value.excludeAuthSub)) return null;
  if (!isNonNegativeInteger(value.eligibleCount)) return null;
  if (!isNonNegativeInteger(value.entryCount)) return null;
  if (value.messageId !== undefined && !isVisibleRef(value.messageId)) return null;
  if (
    value.lastError !== undefined &&
    (typeof value.lastError !== "string" ||
      value.lastError.length > MESSAGE_BROADCAST_LAST_ERROR_MAX_CHARS)
  ) {
    return null;
  }
  if (!isNonNegativeInteger(value.createdAt) || !isNonNegativeInteger(value.updatedAt)) {
    return null;
  }
  return {
    broadcastId: value.broadcastId,
    status: value.status,
    revision: value.revision,
    subject: content.subject,
    body: content.body,
    ...(value.authCursor === undefined ? {} : { authCursor: value.authCursor }),
    ...(value.audienceId === undefined ? {} : { audienceId: value.audienceId }),
    excludeAuthSub: value.excludeAuthSub,
    eligibleCount: value.eligibleCount,
    entryCount: value.entryCount,
    ...(value.messageId === undefined ? {} : { messageId: value.messageId }),
    ...(value.lastError === undefined ? {} : { lastError: value.lastError }),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function isTerminalBroadcastStatus(status: MessageBroadcastStatus): boolean {
  return MESSAGE_BROADCAST_TERMINAL_STATUSES.includes(status);
}

export function isTerminalNonSentBroadcastStatus(status: MessageBroadcastStatus): boolean {
  return (MESSAGE_BROADCAST_TERMINAL_NON_SENT_STATUSES as readonly string[]).includes(status);
}

/** The initiating admin (stored as excludeAuthSub) is the sole record owner. */
export function isBroadcastRecordOwner(
  record: Pick<MessageBroadcastRecord, "excludeAuthSub">,
  authSub: string,
): boolean {
  return record.excludeAuthSub === authSub;
}

function sortNewestFirst(records: MessageBroadcastRecord[]): MessageBroadcastRecord[] {
  return [...records].sort((left, right) =>
    right.createdAt === left.createdAt
      ? right.broadcastId.localeCompare(left.broadcastId)
      : right.createdAt - left.createdAt,
  );
}

function oldestTerminalIndex(records: MessageBroadcastRecord[]): number {
  let index = -1;
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!;
    if (!isTerminalBroadcastStatus(record.status)) continue;
    if (index === -1) {
      index = i;
      continue;
    }
    const previous = records[index]!;
    if (
      record.createdAt < previous.createdAt ||
      (record.createdAt === previous.createdAt &&
        record.broadcastId.localeCompare(previous.broadcastId) < 0)
    ) {
      index = i;
    }
  }
  return index;
}

function serializeRecords(records: MessageBroadcastRecord[]): string {
  return JSON.stringify(records);
}

/**
 * Bound stored records: terminal-only 90-day expiry, oldest-terminal eviction
 * to the 50-record cap, and serialized UTF-8 16 MiB budget. Active records are
 * never evicted; an active-only overage fails closed with a typed error.
 */
export function pruneBroadcastRecords(
  records: MessageBroadcastRecord[],
  nowSeconds: number,
): MessageBroadcastRecord[] {
  const cutoff = nowSeconds - MESSAGE_BROADCAST_RETENTION_DAYS * 86_400;
  const bounded = sortNewestFirst(
    records.filter(
      (record) =>
        !isTerminalBroadcastStatus(record.status) || record.updatedAt >= cutoff,
    ),
  );
  if (bounded.length > MESSAGE_BROADCAST_MAX_RECORDS) {
    while (bounded.length > MESSAGE_BROADCAST_MAX_RECORDS) {
      const index = oldestTerminalIndex(bounded);
      if (index === -1) {
        throw new MessageBroadcastStorageError(
          "cap_full",
          "broadcast storage is full of active records",
        );
      }
      bounded.splice(index, 1);
    }
  }
  if (utf8ByteLength(serializeRecords(bounded)) > MESSAGE_BROADCAST_MAX_BYTES) {
    while (utf8ByteLength(serializeRecords(bounded)) > MESSAGE_BROADCAST_MAX_BYTES) {
      const index = oldestTerminalIndex(bounded);
      if (index === -1) {
        throw new MessageBroadcastStorageError(
          "oversized",
          "broadcast storage exceeds the 16 MiB budget",
        );
      }
      bounded.splice(index, 1);
    }
  }
  // Always return a fresh validated copy.
  return bounded.map((record) => {
    const validated = parseRecord(record);
    if (!validated) {
      throw new MessageBroadcastStorageError(
        "unreadable",
        "stored broadcast data contains an invalid record",
      );
    }
    return validated;
  });
}

function parseStoredRaw(
  raw: string | undefined,
  nowSeconds: number,
  options: { prune: boolean },
): MessageBroadcastRecord[] {
  if (raw === undefined) return [];
  if (utf8ByteLength(raw) > MESSAGE_BROADCAST_MAX_BYTES) {
    throw new MessageBroadcastStorageError(
      "oversized",
      "stored broadcast data exceeds the 16 MiB budget",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MessageBroadcastStorageError("unreadable", "stored broadcast data is not valid JSON");
  }
  if (!Array.isArray(parsed)) {
    throw new MessageBroadcastStorageError("unreadable", "stored broadcast data must be an array");
  }
  if (parsed.length > MESSAGE_BROADCAST_MAX_RECORDS) {
    throw new MessageBroadcastStorageError(
      "oversized",
      "stored broadcast data exceeds the 50-record budget",
    );
  }
  const records: MessageBroadcastRecord[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    const record = parseRecord(item);
    if (!record) {
      throw new MessageBroadcastStorageError(
        "unreadable",
        "stored broadcast data contains an invalid record",
      );
    }
    if (seen.has(record.broadcastId)) {
      throw new MessageBroadcastStorageError(
        "unreadable",
        `stored broadcast data contains duplicate broadcast id "${record.broadcastId}"`,
      );
    }
    seen.add(record.broadcastId);
    records.push(record);
  }
  return options.prune ? pruneBroadcastRecords(records, nowSeconds) : records;
}

/** Read the bounded operational list; invalid, duplicate, corrupt, or oversized storage fails closed. */
export function readBroadcastRecords(
  nowSeconds: number = Math.floor(Date.now() / 1000),
): MessageBroadcastRecord[] {
  return parseStoredRaw(getSiteConfig(MESSAGE_BROADCASTS_CONFIG_KEY), nowSeconds, {
    prune: true,
  });
}

type BroadcastTransactionHandler<T> = (
  records: MessageBroadcastRecord[],
) => { result: T; next?: MessageBroadcastRecord[] };

function transactBroadcastRecords<T>(
  nowSeconds: number,
  handler: BroadcastTransactionHandler<T>,
): T {
  return transactSiteConfig<T>(MESSAGE_BROADCASTS_CONFIG_KEY, (raw) => {
    const current = parseStoredRaw(raw, nowSeconds, { prune: true });
    const outcome = handler(current);
    if (outcome.next === undefined) return { result: outcome.result };
    const pruned = pruneBroadcastRecords(outcome.next, nowSeconds);
    if (pruned.length > MESSAGE_BROADCAST_MAX_RECORDS) {
      throw new MessageBroadcastStorageError(
        "cap_full",
        "broadcast storage exceeds the 50-record budget",
      );
    }
    const activeCount = pruned.filter(
      (record) => !isTerminalBroadcastStatus(record.status),
    ).length;
    if (activeCount > MESSAGE_BROADCAST_MAX_ACTIVE) {
      throw new MessageBroadcastStorageError(
        "active_cap",
        "broadcast storage has reached the active broadcast limit",
      );
    }
    const serialized = serializeRecords(pruned);
    if (utf8ByteLength(serialized) > MESSAGE_BROADCAST_MAX_BYTES) {
      throw new MessageBroadcastStorageError(
        "oversized",
        "broadcast storage exceeds the 16 MiB budget",
      );
    }
    return { result: outcome.result, next: serialized };
  });
}

export function findBroadcastRecord(
  broadcastId: string,
  records: MessageBroadcastRecord[] = readBroadcastRecords(),
): MessageBroadcastRecord | null {
  if (!isBroadcastId(broadcastId)) return null;
  return records.find((record) => record.broadcastId === broadcastId) ?? null;
}

export function newBroadcastRecord(input: {
  broadcastId: string;
  excludeAuthSub: string;
  subject: string;
  body: string;
  nowSeconds: number;
}): MessageBroadcastRecord {
  if (!isBroadcastId(input.broadcastId)) {
    throw new Error("invalid broadcast id");
  }
  if (!isVisibleRef(input.excludeAuthSub)) {
    throw new Error("invalid broadcast exclude auth sub");
  }
  const content = validateBroadcastContent(input.subject, input.body);
  if (!content.ok) throw new Error(content.error);
  if (!isPositiveInteger(input.nowSeconds)) {
    throw new Error("invalid broadcast timestamp");
  }
  return {
    broadcastId: input.broadcastId,
    status: "scanning",
    revision: 1,
    subject: content.subject,
    body: content.body,
    excludeAuthSub: input.excludeAuthSub,
    eligibleCount: 0,
    entryCount: 0,
    createdAt: input.nowSeconds,
    updatedAt: input.nowSeconds,
  };
}

export type StartBroadcastResult =
  | { kind: "created"; record: MessageBroadcastRecord }
  | { kind: "resumed"; record: MessageBroadcastRecord }
  | { kind: "content_mismatch"; record: MessageBroadcastRecord }
  | { kind: "owner_conflict"; record: MessageBroadcastRecord }
  | { kind: "terminal"; record: MessageBroadcastRecord };

/**
 * Start or resume one payload-keyed broadcast with transactional CAS. Absent
 * creates a fresh scanning record; identical active owner payload resumes;
 * changed content, another owner, and terminal states never overwrite.
 */
export function startOrResumeBroadcastRecord(input: {
  broadcastId: string;
  excludeAuthSub: string;
  subject: string;
  body: string;
  nowSeconds: number;
}): StartBroadcastResult {
  if (!isBroadcastId(input.broadcastId)) {
    throw new Error("invalid broadcast id");
  }
  if (!isVisibleRef(input.excludeAuthSub)) {
    throw new Error("invalid broadcast exclude auth sub");
  }
  const content = validateBroadcastContent(input.subject, input.body);
  if (!content.ok) throw new Error(content.error);
  const fresh = newBroadcastRecord(input);
  return transactBroadcastRecords<StartBroadcastResult>(input.nowSeconds, (records) => {
    const existing = records.find((record) => record.broadcastId === input.broadcastId);
    if (existing) {
      if (existing.excludeAuthSub !== input.excludeAuthSub) {
        return { result: { kind: "owner_conflict", record: existing } };
      }
      if (isTerminalBroadcastStatus(existing.status)) {
        return { result: { kind: "terminal", record: existing } };
      }
      if (existing.subject === content.subject && existing.body === content.body) {
        return { result: { kind: "resumed", record: existing } };
      }
      return { result: { kind: "content_mismatch", record: existing } };
    }
    const activeCount = records.filter(
      (record) => !isTerminalBroadcastStatus(record.status),
    ).length;
    if (activeCount >= MESSAGE_BROADCAST_MAX_ACTIVE) {
      throw new MessageBroadcastStorageError(
        "active_cap",
        "broadcast storage has reached the active broadcast limit",
      );
    }
    const next = pruneBroadcastRecords([...records, fresh], input.nowSeconds);
    return { next, result: { kind: "created", record: fresh } };
  });
}

/** Low-level save used by tests/imports; enforces the same strict budgets. */
export function saveBroadcastRecord(
  record: MessageBroadcastRecord,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): MessageBroadcastRecord[] {
  const validated = parseRecord(record);
  if (!validated) throw new Error("invalid broadcast record");
  return transactBroadcastRecords(nowSeconds, (records) => {
    const existing = records.filter((item) => item.broadcastId !== validated.broadcastId);
    const next = pruneBroadcastRecords([...existing, validated], nowSeconds);
    return { result: next, next };
  });
}

export interface BroadcastRecordPatch {
  status?: MessageBroadcastStatus;
  authCursor?: string | null;
  audienceId?: string | null;
  eligibleCount?: number;
  entryCount?: number;
  messageId?: string | null;
  lastError?: string | null;
}

export interface BroadcastUpdateGuard {
  expectedOwner?: string;
  expectedRevision?: number;
  allowedStatuses?: readonly MessageBroadcastStatus[];
}

export type BroadcastUpdateReason =
  | "not_found"
  | "owner_mismatch"
  | "status_mismatch"
  | "revision_mismatch";

export type BroadcastUpdateOutcome =
  | { ok: true; record: MessageBroadcastRecord }
  | { ok: false; reason: BroadcastUpdateReason; record: MessageBroadcastRecord | null };

function applyPatch(
  current: MessageBroadcastRecord,
  patch: BroadcastRecordPatch,
  nowSeconds: number,
): MessageBroadcastRecord {
  if (current.status === "sent" && patch.status !== undefined && patch.status !== "sent") {
    throw new Error("sent broadcast cannot be downgraded");
  }
  const next: MessageBroadcastRecord = {
    ...current,
    ...(patch.status === undefined ? {} : { status: patch.status }),
    ...(patch.eligibleCount === undefined ? {} : { eligibleCount: patch.eligibleCount }),
    ...(patch.entryCount === undefined ? {} : { entryCount: patch.entryCount }),
    revision: current.revision + 1,
    updatedAt: nowSeconds,
  };
  if (patch.authCursor !== undefined) {
    if (patch.authCursor === null) delete next.authCursor;
    else next.authCursor = patch.authCursor;
  }
  if (patch.audienceId !== undefined) {
    if (patch.audienceId === null) delete next.audienceId;
    else next.audienceId = patch.audienceId;
  }
  if (patch.messageId !== undefined) {
    if (patch.messageId === null) delete next.messageId;
    else next.messageId = patch.messageId;
  }
  if (patch.lastError !== undefined) {
    if (patch.lastError === null) delete next.lastError;
    else next.lastError = patch.lastError;
  }
  const validated = parseRecord(next);
  if (!validated) throw new Error("invalid broadcast record update");
  return validated;
}

export function updateBroadcastRecordOutcome(
  broadcastId: string,
  patch: BroadcastRecordPatch,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  guard: BroadcastUpdateGuard = {},
): BroadcastUpdateOutcome {
  return transactBroadcastRecords<BroadcastUpdateOutcome>(nowSeconds, (records) => {
    const current = records.find((record) => record.broadcastId === broadcastId) ?? null;
    if (!current) return { result: { ok: false, reason: "not_found", record: null } };
    if (guard.expectedOwner !== undefined && current.excludeAuthSub !== guard.expectedOwner) {
      return { result: { ok: false, reason: "owner_mismatch", record: current } };
    }
    if (
      guard.allowedStatuses !== undefined &&
      !guard.allowedStatuses.includes(current.status)
    ) {
      return { result: { ok: false, reason: "status_mismatch", record: current } };
    }
    if (guard.expectedRevision !== undefined && current.revision !== guard.expectedRevision) {
      return { result: { ok: false, reason: "revision_mismatch", record: current } };
    }
    if (current.status === "sent" && patch.status !== undefined && patch.status !== "sent") {
      return { result: { ok: false, reason: "status_mismatch", record: current } };
    }
    const updated = applyPatch(current, patch, nowSeconds);
    const next = records.map((record) =>
      record.broadcastId === broadcastId ? updated : record,
    );
    return { result: { ok: true, record: updated }, next };
  });
}

export function updateBroadcastRecord(
  broadcastId: string,
  patch: BroadcastRecordPatch,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  guard: BroadcastUpdateGuard = {},
): MessageBroadcastRecord | null {
  const outcome = updateBroadcastRecordOutcome(broadcastId, patch, nowSeconds, guard);
  return outcome.ok ? outcome.record : null;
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

/** A short/empty auth page also indicates completion (nextCursor is primary). */
export function isShortAuthPage(itemCount: number, pageLimit: number): boolean {
  return itemCount < Math.max(1, Math.min(200, pageLimit));
}

export function truncateBroadcastError(message: string): string {
  return message.length <= MESSAGE_BROADCAST_LAST_ERROR_MAX_CHARS
    ? message
    : `${message.slice(0, MESSAGE_BROADCAST_LAST_ERROR_MAX_CHARS - 3)}...`;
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
