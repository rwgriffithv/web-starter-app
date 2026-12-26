import {
  MessageServiceError,
  addAudienceEntries,
  createAudience,
  deleteAudience,
  getAudience,
  sealAudience,
  sendAudienceMessage,
  type AudienceEntriesResult,
  type AudienceMetadata,
  type ConversationResult,
  type CreateAudienceInput,
  type CreateAudienceResult,
  type MessageEnvelopeInput,
} from "./message-client";
import {
  buildPlaintextEnvelope,
  validateMessageStructuredPayload,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";
import { moderationTextForPayload } from "./message-moderation";
import { senderDisplayNameForSend } from "./message-sender";
import {
  groupSendBudget,
  type MessageRuntimeLimits,
} from "./message-groups";
import {
  MessageBroadcastStorageError,
  broadcastIdempotencyKey,
  findBroadcastRecord,
  isBroadcastRecordOwner,
  isTerminalNonSentBroadcastStatus,
  readBroadcastRecords,
  updateBroadcastRecordOutcome,
  type MessageBroadcastRecord,
} from "./message-broadcasts";

export interface AudienceServiceContext {
  token: string;
  /** Authenticated admin auth sub; server-only broadcast record owner scope. */
  authSub: string;
  /** Full runtime fan-out grant budget derived from groupSendBudget(limits). */
  maxRecipients: number;
}

/** Every staged-audience operation mints `message_send` with the full group budget. */
export function broadcastAudienceContext(
  token: string,
  authSub: string,
  limits: MessageRuntimeLimits,
): AudienceServiceContext {
  return { token, authSub, maxRecipients: groupSendBudget(limits).maxRecipients };
}

export async function createBroadcastAudience(
  context: AudienceServiceContext,
  input: CreateAudienceInput = {},
): Promise<CreateAudienceResult> {
  return createAudience(context.token, context.maxRecipients, input);
}

export async function addBroadcastAudienceEntries(
  context: AudienceServiceContext,
  audienceId: string,
  add: string[],
): Promise<AudienceEntriesResult> {
  return addAudienceEntries(context.token, context.maxRecipients, audienceId, add);
}

export async function sealBroadcastAudience(
  context: AudienceServiceContext,
  audienceId: string,
): Promise<AudienceMetadata> {
  return sealAudience(context.token, context.maxRecipients, audienceId);
}

export interface BroadcastEnvelopeInput {
  broadcastId: string;
  subject: string;
  body: string;
  kind?: string;
  notificationPath?: string;
  senderDisplayName?: string | null;
}

/**
 * Compose the explicit plaintext envelope for one admin broadcast. Content is
 * validated with the shared canonical Preset A payload rules before building
 * the canonical envelope; no sender notification flag exists.
 */
export function composeBroadcastEnvelopeInput(
  input: BroadcastEnvelopeInput,
): MessageEnvelopeInput {
  const payload: MessageStructuredPayload = validateMessageStructuredPayload({
    kind: input.kind ?? "demo_note",
    subject: input.subject,
    body: input.body,
  });
  const displayName = senderDisplayNameForSend(input.senderDisplayName);
  return {
    idempotencyKey: broadcastIdempotencyKey(input.broadcastId),
    contentProtection: "plaintext",
    contentEnvelope: buildPlaintextEnvelope(payload),
    moderationText: moderationTextForPayload(payload),
    ...(input.notificationPath === undefined
      ? {}
      : { notificationPath: input.notificationPath }),
    ...(displayName === undefined ? {} : { senderDisplayName: displayName }),
  };
}

export async function sendBroadcastAudience(
  context: AudienceServiceContext,
  audienceId: string,
  input: MessageEnvelopeInput,
): Promise<ConversationResult> {
  return sendAudienceMessage(context.token, context.maxRecipients, audienceId, input);
}

const STRUCTURED_NON_TRANSIENT_CODES = new Set([
  "invalid_request",
  "capability_scope",
  "recipient_limit",
  "audience_limit",
  "invalid_state",
  "idempotency_conflict",
  "idempotency_expired",
  "no_recipients",
  "not_found",
  "thread_participant_limit",
]);

export function isNotFoundError(error: unknown): boolean {
  return error instanceof MessageServiceError && (error.code === "not_found" || error.status === 404);
}

export function isInvalidStateError(error: unknown): boolean {
  return error instanceof MessageServiceError && error.code === "invalid_state";
}

/**
 * Transport, timeout, 5xx, 429 rate-limit/backlog and auth-availability errors
 * stay resumable; structured cap/budget/state errors stop the workflow with
 * cleanup. `audience_limit` is a structured cap error even though it is 429.
 */
export function isTransientBroadcastError(error: unknown): boolean {
  if (!(error instanceof MessageServiceError)) return false;
  if (STRUCTURED_NON_TRANSIENT_CODES.has(error.code)) return false;
  if (error.source === "auth") return true;
  if (error.status === 0 || error.status === 429 || error.status >= 500) return true;
  return (
    error.code === "rate_limited" ||
    error.code === "fanout_backlog_full" ||
    error.code === "timeout" ||
    error.code === "unavailable" ||
    error.code === "invalid_response" ||
    error.code === "auth_unavailable"
  );
}

export type AudienceFetchResult =
  | { kind: "found"; audience: AudienceMetadata }
  | { kind: "not_found" }
  | { kind: "failed"; error: unknown };

export async function fetchBroadcastAudience(
  context: AudienceServiceContext,
  audienceId: string,
): Promise<AudienceFetchResult> {
  try {
    return {
      kind: "found",
      audience: await getAudience(context.token, context.maxRecipients, audienceId),
    };
  } catch (error) {
    if (isNotFoundError(error)) return { kind: "not_found" };
    return { kind: "failed", error };
  }
}

export type AudienceDeleteResult =
  | { kind: "deleted" }
  | { kind: "not_found" }
  | { kind: "sent"; audience: AudienceMetadata }
  | { kind: "failed"; error: unknown };

/**
 * Delete a collecting/sealed audience. Success/404 releases the reference;
 * `invalid_state` means a concurrent send won, so fetch and classify `sent`
 * (or treat a vanished audience as cleaned).
 */
export async function deleteBroadcastAudience(
  context: AudienceServiceContext,
  audienceId: string,
): Promise<AudienceDeleteResult> {
  try {
    await deleteAudience(context.token, context.maxRecipients, audienceId);
    return { kind: "deleted" };
  } catch (error) {
    if (isNotFoundError(error)) return { kind: "not_found" };
    if (!isInvalidStateError(error)) return { kind: "failed", error };
    const fetched = await fetchBroadcastAudience(context, audienceId);
    if (fetched.kind === "found" && fetched.audience.state === "sent") {
      return { kind: "sent", audience: fetched.audience };
    }
    if (fetched.kind === "not_found") return { kind: "not_found" };
    return {
      kind: "failed",
      error: fetched.kind === "failed" ? fetched.error : error,
    };
  }
}

export function reconcileBroadcastSent(
  broadcastId: string,
  audience: AudienceMetadata,
  nowSeconds: number,
  expectedOwner?: string,
): MessageBroadcastRecord | null {
  const outcome = updateBroadcastRecordOutcome(
    broadcastId,
    {
      status: "sent",
      audienceId: null,
      lastError: null,
      messageId: audience.messageId ?? null,
    },
    nowSeconds,
    expectedOwner === undefined ? {} : { expectedOwner },
  );
  return outcome.ok ? outcome.record : null;
}

export type TerminalCleanupResult =
  | { kind: "cleared"; record: MessageBroadcastRecord | null }
  | { kind: "sent"; record: MessageBroadcastRecord | null }
  | { kind: "retained"; record: MessageBroadcastRecord | null; error: unknown };

/**
 * Clean up one terminal non-sent record's staged audience. Success/404 clears
 * `audienceId`; `invalid_state` reconciles a concurrent send to `sent`;
 * transient failures retain the id for the next sweep.
 */
export async function cleanupTerminalBroadcastRecord(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  nowSeconds: number,
): Promise<TerminalCleanupResult> {
  // Defensive owner guard: a mismatched record is never treated as cleaned,
  // never calls DELETE for another owner's audience, and never mutates it.
  if (!isBroadcastRecordOwner(record, context.authSub)) {
    return {
      kind: "retained",
      record,
      error: new Error("broadcast record is owned by another admin"),
    };
  }
  const audienceId = record.audienceId;
  try {
    if (audienceId === undefined) {
      return {
        kind: "cleared",
        record: findBroadcastRecord(record.broadcastId, readBroadcastRecords(nowSeconds)),
      };
    }
    const outcome = await deleteBroadcastAudience(context, audienceId);
    if (outcome.kind === "deleted" || outcome.kind === "not_found") {
      const updated = updateBroadcastRecordOutcome(
        record.broadcastId,
        { audienceId: null },
        nowSeconds,
        {
          expectedOwner: context.authSub,
          expectedRevision: record.revision,
          allowedStatuses: [record.status],
        },
      );
      if (!updated.ok) {
        return {
          kind: "retained",
          record: updated.record ?? record,
          error: new Error("broadcast record changed in another session"),
        };
      }
      return { kind: "cleared", record: updated.record };
    }
    if (outcome.kind === "sent") {
      return {
        kind: "sent",
        record: reconcileBroadcastSent(
          record.broadcastId,
          outcome.audience,
          nowSeconds,
          context.authSub,
        ),
      };
    }
    return { kind: "retained", record, error: outcome.error };
  } catch (error) {
    if (error instanceof MessageBroadcastStorageError) {
      return { kind: "retained", record, error };
    }
    throw error;
  }
}

export type SweepResult =
  | { ok: true; cleared: number; reconciledSent: number }
  | { ok: false; error: unknown };

/**
 * Bounded owner-scoped sweep over terminal non-sent broadcast records that
 * still carry an audience id. The current admin's sweep never touches another
 * admin's records; any failure prevents creation so a stuck cleanup cannot
 * accumulate open audiences.
 */
export async function sweepTerminalBroadcastAudiences(
  context: AudienceServiceContext,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<SweepResult> {
  let records: MessageBroadcastRecord[];
  try {
    records = readBroadcastRecords(nowSeconds);
  } catch (error) {
    if (error instanceof MessageBroadcastStorageError) return { ok: false, error };
    throw error;
  }
  let cleared = 0;
  let reconciledSent = 0;
  for (const record of records) {
    if (
      !isBroadcastRecordOwner(record, context.authSub) ||
      !isTerminalNonSentBroadcastStatus(record.status) ||
      record.audienceId === undefined
    ) {
      continue;
    }
    const outcome = await cleanupTerminalBroadcastRecord(context, record, nowSeconds);
    if (outcome.kind === "retained") return { ok: false, error: outcome.error };
    if (outcome.kind === "sent") reconciledSent += 1;
    else cleared += 1;
  }
  return { ok: true, cleared, reconciledSent };
}
