"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import {
  AuthServiceError,
  listUsersPage,
  type IdentityUser,
} from "@/lib/auth-client";
import { isRecord } from "@/lib/guards";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
  type MessageRuntimeLimits,
} from "@/lib/message-groups";
import {
  MESSAGE_BROADCAST_MAX_WINDOW_PAGES,
  MessageBroadcastStorageError,
  broadcastAudienceClientKey,
  broadcastPageLimit,
  broadcastTerminalReason,
  findBroadcastRecord,
  isBroadcastId,
  isBroadcastRecordOwner,
  isTerminalBroadcastStatus,
  readBroadcastRecords,
  splitAudienceBatches,
  startOrResumeBroadcastRecord,
  truncateBroadcastError,
  updateBroadcastRecordOutcome,
  validateBroadcastContent,
  type MessageBroadcastRecord,
  type MessageBroadcastStatus,
} from "@/lib/message-broadcasts";
import {
  addBroadcastAudienceEntries,
  broadcastAudienceContext,
  cleanupTerminalBroadcastRecord,
  composeBroadcastEnvelopeInput,
  createBroadcastAudience,
  fetchBroadcastAudience,
  isTransientBroadcastError,
  reconcileBroadcastSent,
  sealBroadcastAudience,
  sendBroadcastAudience,
  sweepTerminalBroadcastAudiences,
  type AudienceServiceContext,
} from "@/lib/message-audiences";
import { isMessageEligibleUser } from "@/lib/message-recipients";
import { senderDisplayNameForSend } from "@/lib/message-sender";
import {
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import { singleFormString } from "@/app/messages/conversation-form";

export interface BroadcastProgress {
  advanced: boolean;
  entryCount: number;
  eligibleCount: number;
}

export interface BroadcastActionState {
  success: boolean;
  error?: string;
  message?: string;
  broadcastId?: string;
  status?: MessageBroadcastStatus;
  continue?: boolean;
  progress?: BroadcastProgress;
}

const BROADCAST_PATH = "/admin/messages/broadcast";

interface AdminSession {
  token: string;
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function storageErrorMessage(error: unknown): string {
  if (error instanceof MessageBroadcastStorageError) {
    if (error.code === "active_cap") {
      return "The broadcast active limit is full. Wait for or clear active broadcasts before starting a new one.";
    }
    return "Broadcast storage is unavailable or invalid; check stored broadcast records before retrying.";
  }
  return "Broadcast storage is unavailable right now.";
}

function revalidateBroadcast(broadcastId?: string, messageId?: string): void {
  revalidatePath(BROADCAST_PATH);
  revalidatePath("/messages/outbox");
  if (messageId !== undefined) {
    revalidatePath(`/messages/outbox/${encodeURIComponent(messageId)}`);
  }
  if (broadcastId !== undefined) {
    revalidatePath(`${BROADCAST_PATH}?broadcast=${encodeURIComponent(broadcastId)}`);
  }
}

async function requireAdminSession(): Promise<
  | { ok: true; session: AdminSession }
  | { ok: false; state: BroadcastActionState }
> {
  if (!(await isAdmin())) {
    return { ok: false, state: { success: false, error: "Unauthorized." } };
  }
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { ok: false, state: { success: false, error: SESSION_EXPIRED_MESSAGE } };
  }
  return { ok: true, session: { token, user } };
}

async function loadLimits(): Promise<
  | { ok: true; limits: MessageRuntimeLimits }
  | { ok: false; state: BroadcastActionState }
> {
  try {
    return { ok: true, limits: await getMessageRuntimeLimits() };
  } catch (error) {
    if (error instanceof MessageRuntimeLimitError) {
      return {
        ok: false,
        state: {
          success: false,
          error: "The message service limits are unavailable right now. Try again shortly.",
        },
      };
    }
    const failure = actionFailure("broadcast limits read", error, "admin");
    return { ok: false, state: { success: false, error: failure.error } };
  }
}

function readRecordsSafe(
  now: number,
): { ok: true; records: MessageBroadcastRecord[] } | { ok: false; state: BroadcastActionState } {
  try {
    return { ok: true, records: readBroadcastRecords(now) };
  } catch (error) {
    return { ok: false, state: { success: false, error: storageErrorMessage(error) } };
  }
}

function terminalState(record: MessageBroadcastRecord): BroadcastActionState {
  return {
    success: false,
    broadcastId: record.broadcastId,
    status: record.status,
    continue: false,
    error:
      broadcastTerminalReason(record) ??
      "This broadcast is finished. Start a new broadcast to send again.",
  };
}

function recordUnavailable(broadcastId: string): BroadcastActionState {
  return {
    success: false,
    broadcastId,
    continue: false,
    error: "This broadcast record is not available. Start a new broadcast.",
  };
}

function changedInAnotherSession(broadcastId: string, record?: MessageBroadcastRecord | null): BroadcastActionState {
  if (record !== undefined && record !== null && isTerminalBroadcastStatus(record.status)) {
    return terminalState(record);
  }
  return {
    success: false,
    broadcastId,
    ...(record?.status === undefined ? {} : { status: record.status }),
    continue: false,
    error: "This broadcast changed in another session. Reload and try again.",
  };
}

function isInvalidAuthCursorError(error: unknown): boolean {
  if (!(error instanceof AuthServiceError) || error.status !== 400) return false;
  if (error.message === "invalid_cursor") return true;
  return (
    isRecord(error.details) &&
    (error.details.error === "invalid_cursor" || error.details.code === "invalid_cursor")
  );
}

async function stopScanningRecord(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  reason: string,
  now: number,
  options: { clearAudienceId?: boolean; baseMessage?: string } = {},
): Promise<BroadcastActionState> {
  const safeReason = truncateBroadcastError(reason);
  const outcome = updateBroadcastRecordOutcome(
    record.broadcastId,
    {
      status: "stopped",
      lastError: safeReason,
      ...(options.clearAudienceId ? { audienceId: null } : {}),
    },
    now,
    {
      expectedOwner: context.authSub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
    if (outcome.reason === "not_found") return recordUnavailable(record.broadcastId);
    return changedInAnotherSession(record.broadcastId, current);
  }
  const updated = outcome.record;
  const baseMessage = options.baseMessage ?? `${safeReason} Start a new broadcast to send again.`;
  if (updated.audienceId === undefined || options.clearAudienceId) {
    revalidateBroadcast(record.broadcastId);
    return {
      success: false,
      broadcastId: record.broadcastId,
      status: "stopped",
      continue: false,
      error: baseMessage,
    };
  }
  const cleanup = await cleanupTerminalBroadcastRecord(context, updated, now);
  if (cleanup.kind === "sent") {
    const reconciled =
      cleanup.record ??
      reconcileBroadcastSent(record.broadcastId, {
        id: "",
        kind: "explicit",
        state: "sent",
        createdAt: now,
      }, now, context.authSub);
    revalidateBroadcast(record.broadcastId, reconciled?.messageId);
    return {
      success: false,
      broadcastId: record.broadcastId,
      status: "sent",
      continue: false,
      error: "This broadcast was sent concurrently and cannot be stopped.",
    };
  }
  if (cleanup.kind === "retained") {
    revalidateBroadcast(record.broadcastId);
    return {
      success: false,
      broadcastId: record.broadcastId,
      status: "stopped",
      continue: false,
      error: `${baseMessage} Pending audience cleanup will retry before the next broadcast.`,
    };
  }
  revalidateBroadcast(record.broadcastId);
  return {
    success: false,
    broadcastId: record.broadcastId,
    status: "stopped",
    continue: false,
    error: baseMessage,
  };
}

async function finishNoRecipients(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  now: number,
): Promise<BroadcastActionState> {
  const outcome = updateBroadcastRecordOutcome(
    record.broadcastId,
    { status: "no_recipients" },
    now,
    {
      expectedOwner: context.authSub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
    return changedInAnotherSession(record.broadcastId, current);
  }
  const updated = outcome.record;
  const cleanup = await cleanupTerminalBroadcastRecord(context, updated, now);
  if (cleanup.kind === "sent") {
    const reconciled = cleanup.record;
    if (reconciled === null) {
      revalidateBroadcast(record.broadcastId);
      return {
        success: false,
        broadcastId: record.broadcastId,
        status: "sent",
        continue: false,
        error: "This broadcast was sent concurrently; reload to view its status.",
      };
    }
    revalidateBroadcast(record.broadcastId, reconciled.messageId);
    return {
      success: true,
      broadcastId: record.broadcastId,
      status: "sent",
      continue: false,
      progress: {
        advanced: true,
        entryCount: reconciled.entryCount,
        eligibleCount: reconciled.eligibleCount,
      },
      message: "Broadcast was sent concurrently; see outbox.",
    };
  }
  if (cleanup.kind === "retained") {
    revalidateBroadcast(record.broadcastId);
    return {
      success: false,
      broadcastId: record.broadcastId,
      status: "no_recipients",
      continue: false,
      error:
        "No eligible recipients were found, but audience cleanup could not be completed. Start a new broadcast later to retry cleanup.",
    };
  }
  revalidateBroadcast(record.broadcastId);
  return {
    success: true,
    broadcastId: record.broadcastId,
    status: "no_recipients",
    continue: false,
    progress: {
      advanced: true,
      entryCount: updated.entryCount,
      eligibleCount: updated.eligibleCount,
    },
    message: "No eligible recipients were found; no message was sent.",
  };
}

function acceptedSentState(
  record: MessageBroadcastRecord,
  messageId: string,
  targetCount: number,
): BroadcastActionState {
  return {
    success: true,
    broadcastId: record.broadcastId,
    status: "sent",
    continue: false,
    progress: {
      advanced: true,
      entryCount: record.entryCount,
      eligibleCount: record.eligibleCount,
    },
    message: `Broadcast sent to ${targetCount} recipient(s).`,
  };
}

function reconcileSentAudience(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  audience: Parameters<typeof reconcileBroadcastSent>[1],
  now: number,
): BroadcastActionState {
  const updated = reconcileBroadcastSent(
    record.broadcastId,
    audience,
    now,
    context.authSub,
  );
  const finalRecord =
    updated ?? findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
  if (finalRecord === null) return recordUnavailable(record.broadcastId);
  if (finalRecord.status !== "sent") {
    if (isTerminalBroadcastStatus(finalRecord.status)) return terminalState(finalRecord);
    return changedInAnotherSession(record.broadcastId, finalRecord);
  }
  revalidateBroadcast(record.broadcastId, finalRecord.messageId);
  if (finalRecord.messageId === undefined) {
    return {
      success: true,
      broadcastId: record.broadcastId,
      status: "sent",
      continue: false,
      message: "This broadcast was already sent; its message is no longer available.",
    };
  }
  return {
    success: true,
    broadcastId: record.broadcastId,
    status: "sent",
    continue: false,
    progress: {
      advanced: true,
      entryCount: finalRecord.entryCount,
      eligibleCount: finalRecord.eligibleCount,
    },
    message: `Broadcast already sent to ${audience.targetCount ?? finalRecord.entryCount} recipient(s).`,
  };
}

async function sendRecordedBroadcast(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  audienceId: string,
  targetCount: number,
  senderDisplayName: string | undefined,
  now: number,
): Promise<BroadcastActionState> {
  const input = composeBroadcastEnvelopeInput({
    broadcastId: record.broadcastId,
    subject: record.subject,
    body: record.body,
    ...(senderDisplayName === undefined ? {} : { senderDisplayName }),
  });
  let result;
  try {
    result = await sendBroadcastAudience(context, audienceId, input);
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      return {
        success: false,
        broadcastId: record.broadcastId,
        status: record.status,
        continue: false,
        error: "The broadcast message send failed transiently. It remains resumable.",
      };
    }
    const fetched = await fetchBroadcastAudience(context, audienceId);
    if (fetched.kind === "found") {
      if (fetched.audience.kind === "explicit" && fetched.audience.state === "sent") {
        return reconcileSentAudience(context, record, fetched.audience, now);
      }
      if (
        fetched.audience.kind === "explicit" &&
        fetched.audience.state === "sealed" &&
        (fetched.audience.targetCount ?? 0) === 0
      ) {
        return finishNoRecipients(context, record, now);
      }
    }
    if (fetched.kind === "not_found") {
      return stopScanningRecord(
        context,
        record,
        "The broadcast audience is no longer available.",
        now,
        { clearAudienceId: true },
      );
    }
    const failure = actionFailure("broadcast message send", error, "send");
    return stopScanningRecord(
      context,
      record,
      failure.error || "The broadcast message send failed.",
      now,
    );
  }

  const messageId = result.message.id;
  const sentTarget = result.fanout?.targetCount ?? targetCount;
  const outcome = updateBroadcastRecordOutcome(
    record.broadcastId,
    {
      status: "sent",
      audienceId: null,
      lastError: null,
      messageId,
    },
    now,
    {
      expectedOwner: context.authSub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
    if (current?.status === "sent" && current.messageId === messageId) {
      revalidateBroadcast(record.broadcastId, messageId);
      return acceptedSentState(current, messageId, sentTarget);
    }
    return changedInAnotherSession(record.broadcastId, current);
  }
  revalidateBroadcast(record.broadcastId, messageId);
  return acceptedSentState(outcome.record, messageId, sentTarget);
}

async function ensureAudienceForRecord(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  now: number,
): Promise<
  | { ok: true; record: MessageBroadcastRecord; audienceId: string }
  | { ok: false; state: BroadcastActionState }
> {
  if (record.audienceId !== undefined) {
    return { ok: true, record, audienceId: record.audienceId };
  }
  let created;
  try {
    created = await createBroadcastAudience(context, {
      clientKey: broadcastAudienceClientKey(record.broadcastId),
    });
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      return {
        ok: false,
        state: {
          success: false,
          broadcastId: record.broadcastId,
          status: record.status,
          continue: false,
          error: "The broadcast audience could not be staged right now. Try again shortly.",
        },
      };
    }
    return {
      ok: false,
      state: await stopScanningRecord(
        context,
        record,
        "The broadcast audience could not be created.",
        now,
      ),
    };
  }
  const outcome = updateBroadcastRecordOutcome(
    record.broadcastId,
    { audienceId: created.audience.id },
    now,
    {
      expectedOwner: context.authSub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
    return { ok: false, state: changedInAnotherSession(record.broadcastId, current) };
  }
  return { ok: true, record: outcome.record, audienceId: created.audience.id };
}

async function startBroadcastImpl(
  session: AdminSession,
  formData: FormData,
): Promise<{ redirectTo: string } | BroadcastActionState> {
  const subject = singleFormString(formData, "subject");
  const body = singleFormString(formData, "body");
  const broadcastId = singleFormString(formData, "broadcastId");
  if (subject === null || body === null || broadcastId === null || !isBroadcastId(broadcastId)) {
    return { success: false, error: "Enter a subject and message to start a broadcast." };
  }
  const validated = validateBroadcastContent(subject, body);
  if (!validated.ok) return { success: false, error: validated.error };

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const context = broadcastAudienceContext(
    session.token,
    session.user.sub,
    limitsResult.limits,
  );
  const now = nowSeconds();

  const sweep = await sweepTerminalBroadcastAudiences(context, now);
  if (!sweep.ok) {
    console.warn("[server] broadcast cleanup sweep failed; refusing to create a new audience");
    if (sweep.error instanceof MessageBroadcastStorageError) {
      return {
        success: false,
        broadcastId,
        error: storageErrorMessage(sweep.error),
      };
    }
    const failure = actionFailure("broadcast cleanup sweep", sweep.error, "send");
    return {
      success: false,
      broadcastId,
      error: `${failure.error} Try again shortly.`,
    };
  }
  if (sweep.cleared > 0 || sweep.reconciledSent > 0) revalidateBroadcast();

  let started;
  try {
    started = startOrResumeBroadcastRecord({
      broadcastId,
      excludeAuthSub: session.user.sub,
      subject: validated.subject,
      body: validated.body,
      nowSeconds: now,
    });
  } catch (error) {
    return { success: false, broadcastId, error: storageErrorMessage(error) };
  }

  if (started.kind === "terminal") {
    return terminalState(started.record);
  }
  if (started.kind === "content_mismatch") {
    return {
      success: false,
      broadcastId,
      status: started.record.status,
      continue: false,
      error:
        "This broadcast id was already used with different content. Change the content or start a new broadcast.",
    };
  }
  if (started.kind === "owner_conflict") {
    return {
      success: false,
      broadcastId,
      status: started.record.status,
      continue: false,
      error: "This broadcast id belongs to another admin. Start a new broadcast.",
    };
  }

  const ensured = await ensureAudienceForRecord(context, started.record, now);
  if (!ensured.ok) return ensured.state;
  revalidateBroadcast(started.record.broadcastId);
  return { redirectTo: `${BROADCAST_PATH}?broadcast=${encodeURIComponent(started.record.broadcastId)}` };
}

export async function startBroadcastAction(
  _prevState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const auth = await requireAdminSession();
  if (!auth.ok) return auth.state;
  let outcome: { redirectTo: string } | BroadcastActionState;
  try {
    outcome = await startBroadcastImpl(auth.session, formData);
  } catch (error) {
    const failure = actionFailure("broadcast start", error, "admin");
    return { success: false, error: failure.error };
  }
  if ("redirectTo" in outcome) redirect(outcome.redirectTo);
  return outcome;
}

async function scanWindow(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  limits: MessageRuntimeLimits,
  now: number,
  senderDisplayName: string | undefined,
): Promise<BroadcastActionState> {
  const pageLimit = broadcastPageLimit(limits.maxGroupBatchRecipients);
  let cursor = record.authCursor;
  let pagesScanned = 0;
  let complete = false;
  let invalidCursorResets = 0;
  const eligibleSubs: string[] = [];
  const seenSubs = new Set<string>();

  while (pagesScanned < MESSAGE_BROADCAST_MAX_WINDOW_PAGES) {
    let page;
    try {
      page = await listUsersPage({
        limit: pageLimit,
        ...(cursor === undefined ? {} : { cursor }),
      });
    } catch (error) {
      if (isInvalidAuthCursorError(error) && cursor !== undefined && invalidCursorResets === 0) {
        const reset = updateBroadcastRecordOutcome(
          record.broadcastId,
          { authCursor: null, eligibleCount: 0 },
          now,
          {
            expectedOwner: context.authSub,
            expectedRevision: record.revision,
            allowedStatuses: ["scanning"],
          },
        );
        if (!reset.ok) {
          const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
          return changedInAnotherSession(record.broadcastId, current);
        }
        record = reset.record;
        cursor = undefined;
        invalidCursorResets += 1;
        continue;
      }
      return {
        success: false,
        broadcastId: record.broadcastId,
        status: record.status,
        continue: false,
        error: "The broadcast could not scan users right now. Try again shortly.",
      };
    }
    pagesScanned += 1;
    for (const item of page.items as IdentityUser[]) {
      if (item.sub === record.excludeAuthSub) continue;
      if (!isMessageEligibleUser(item, now)) continue;
      if (seenSubs.has(item.sub)) continue;
      seenSubs.add(item.sub);
      eligibleSubs.push(item.sub);
    }
    if (page.nextCursor === undefined) {
      complete = true;
      cursor = undefined;
      break;
    }
    cursor = page.nextCursor;
  }

  let latestEntryCount = record.entryCount;
  let addedCount = 0;
  const batches = splitAudienceBatches(eligibleSubs, limits.maxGroupBatchRecipients);
  for (const batch of batches) {
    try {
      const entries = await addBroadcastAudienceEntries(context, record.audienceId!, batch);
      latestEntryCount = entries.entryCount;
      addedCount += entries.added;
    } catch (error) {
      if (isTransientBroadcastError(error)) {
        return {
          success: false,
          broadcastId: record.broadcastId,
          status: record.status,
          continue: false,
          error: "The broadcast could not stage recipients right now. Try again shortly.",
        };
      }
      return stopScanningRecord(
        context,
        record,
        "The broadcast could not stage recipients.",
        now,
      );
    }
  }

  const outcome = updateBroadcastRecordOutcome(
    record.broadcastId,
    {
      ...(cursor === undefined ? { authCursor: null } : { authCursor: cursor }),
      eligibleCount: record.eligibleCount + eligibleSubs.length,
      entryCount: latestEntryCount,
    },
    now,
    {
      expectedOwner: context.authSub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
    return changedInAnotherSession(record.broadcastId, current);
  }
  record = outcome.record;
  const progress: BroadcastProgress = {
    advanced: pagesScanned > 0 || addedCount > 0 || eligibleSubs.length > 0,
    entryCount: latestEntryCount,
    eligibleCount: record.eligibleCount,
  };
  if (!complete) {
    revalidateBroadcast(record.broadcastId);
    return {
      success: true,
      broadcastId: record.broadcastId,
      status: "scanning",
      continue: true,
      progress,
      message: `Scanned ${pagesScanned} auth page(s); staged ${latestEntryCount} recipient(s).`,
    };
  }

  let sealed;
  try {
    sealed = await sealBroadcastAudience(context, record.audienceId!);
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      return {
        success: false,
        broadcastId: record.broadcastId,
        status: "scanning",
        continue: false,
        error: "The broadcast audience could not be sealed right now. Try again shortly.",
      };
    }
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience could not be sealed.",
      now,
    );
  }
  if (sealed.kind !== "explicit") {
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience metadata was invalid.",
      now,
    );
  }
  if (sealed.state === "sent") {
    return reconcileSentAudience(context, record, sealed, now);
  }
  if (sealed.state !== "sealed") {
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience could not be sealed.",
      now,
    );
  }
  if (sealed.entryCount !== undefined && sealed.entryCount !== record.entryCount) {
    const synced = updateBroadcastRecordOutcome(
      record.broadcastId,
      { entryCount: sealed.entryCount },
      now,
      {
        expectedOwner: context.authSub,
        expectedRevision: record.revision,
        allowedStatuses: ["scanning"],
      },
    );
    if (!synced.ok) {
      const current = findBroadcastRecord(record.broadcastId, readBroadcastRecords(now));
      return changedInAnotherSession(record.broadcastId, current);
    }
    record = synced.record;
  }
  const targetCount = sealed.targetCount ?? 0;
  if (targetCount === 0) return finishNoRecipients(context, record, now);
  return sendRecordedBroadcast(
    context,
    record,
    record.audienceId!,
    targetCount,
    senderDisplayName,
    now,
  );
}

async function advanceBroadcastImpl(
  session: AdminSession,
  formData: FormData,
): Promise<BroadcastActionState> {
  const broadcastId = singleFormString(formData, "broadcastId");
  if (broadcastId === null || !isBroadcastId(broadcastId)) {
    return { success: false, error: "Start a new broadcast to continue." };
  }
  const now = nowSeconds();
  const recordsResult = readRecordsSafe(now);
  if (!recordsResult.ok) return recordsResult.state;
  let record = findBroadcastRecord(broadcastId, recordsResult.records);
  if (record === null) return recordUnavailable(broadcastId);
  if (!isBroadcastRecordOwner(record, session.user.sub)) {
    return {
      success: false,
      broadcastId,
      status: record.status,
      continue: false,
      error: "Only the admin who started this broadcast can continue it. This view is read-only.",
    };
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalState(record);

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const limits = limitsResult.limits;
  const context = broadcastAudienceContext(session.token, session.user.sub, limits);

  const ensured = await ensureAudienceForRecord(context, record, now);
  if (!ensured.ok) return ensured.state;
  record = ensured.record;
  const audienceId = ensured.audienceId;

  const fetched = await fetchBroadcastAudience(context, audienceId);
  if (fetched.kind === "not_found") {
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience is no longer available.",
      now,
      { clearAudienceId: true },
    );
  }
  if (fetched.kind === "failed") {
    if (isTransientBroadcastError(fetched.error)) {
      return {
        success: false,
        broadcastId,
        status: record.status,
        continue: false,
        error: "The broadcast audience lookup failed transiently. It remains resumable.",
      };
    }
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience metadata could not be read.",
      now,
    );
  }
  const audience = fetched.audience;
  if (audience.kind !== "explicit") {
    return stopScanningRecord(
      context,
      record,
      "The broadcast audience metadata was invalid.",
      now,
    );
  }
  if (audience.state === "sent") {
    return reconcileSentAudience(context, record, audience, now);
  }
  if (audience.entryCount !== undefined && audience.entryCount !== record.entryCount) {
    const synced = updateBroadcastRecordOutcome(
      broadcastId,
      { entryCount: audience.entryCount },
      now,
      {
        expectedOwner: context.authSub,
        expectedRevision: record.revision,
        allowedStatuses: ["scanning"],
      },
    );
    if (!synced.ok) {
      const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
      return changedInAnotherSession(broadcastId, current);
    }
    record = synced.record;
  }
  if (audience.state === "sealed") {
    const targetCount = audience.targetCount ?? 0;
    if (targetCount === 0) return finishNoRecipients(context, record, now);
    return sendRecordedBroadcast(
      context,
      record,
      audienceId,
      targetCount,
      senderDisplayNameForSend(session.user.name),
      now,
    );
  }

  const scanned = await scanWindow(
    context,
    record,
    limits,
    now,
    senderDisplayNameForSend(session.user.name),
  );
  if (scanned.status !== "scanning" || scanned.continue === true) return scanned;
  // scanWindow handles sealing/sending once complete; this branch is only for
  // explicit terminal/failure states returned above.
  return scanned;
}

export async function advanceBroadcastAction(
  _prevState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const auth = await requireAdminSession();
  if (!auth.ok) return auth.state;
  try {
    return await advanceBroadcastImpl(auth.session, formData);
  } catch (error) {
    const failure = actionFailure("broadcast advance", error, "admin");
    return { success: false, error: failure.error };
  }
}

async function abandonBroadcastImpl(
  session: AdminSession,
  formData: FormData,
): Promise<BroadcastActionState> {
  const broadcastId = singleFormString(formData, "broadcastId");
  if (broadcastId === null || !isBroadcastId(broadcastId)) {
    return { success: false, error: "Start a new broadcast to continue." };
  }
  const now = nowSeconds();
  const recordsResult = readRecordsSafe(now);
  if (!recordsResult.ok) return recordsResult.state;
  const record = findBroadcastRecord(broadcastId, recordsResult.records);
  if (record === null) return recordUnavailable(broadcastId);
  if (!isBroadcastRecordOwner(record, session.user.sub)) {
    return {
      success: false,
      broadcastId,
      status: record.status,
      continue: false,
      error: "Only the admin who started this broadcast can abandon it.",
    };
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalState(record);

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const context = broadcastAudienceContext(
    session.token,
    session.user.sub,
    limitsResult.limits,
  );
  const outcome = updateBroadcastRecordOutcome(
    broadcastId,
    { status: "abandoned" },
    now,
    {
      expectedOwner: session.user.sub,
      expectedRevision: record.revision,
      allowedStatuses: ["scanning"],
    },
  );
  if (!outcome.ok) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    return changedInAnotherSession(broadcastId, current);
  }
  const updated = outcome.record;
  if (updated.audienceId === undefined) {
    revalidateBroadcast(broadcastId);
    return {
      success: true,
      broadcastId,
      status: "abandoned",
      continue: false,
      message: "Broadcast abandoned. Start a new broadcast to send again.",
    };
  }
  const cleanup = await cleanupTerminalBroadcastRecord(context, updated, now);
  if (cleanup.kind === "sent") {
    const reconciled = cleanup.record;
    revalidateBroadcast(broadcastId, reconciled?.messageId);
    return {
      success: false,
      broadcastId,
      status: "sent",
      continue: false,
      error: "This broadcast was sent concurrently before it could be abandoned.",
    };
  }
  if (cleanup.kind === "retained") {
    revalidateBroadcast(broadcastId);
    return {
      success: true,
      broadcastId,
      status: "abandoned",
      continue: false,
      message:
        "Broadcast abandoned. Pending audience cleanup will retry before the next broadcast.",
    };
  }
  revalidateBroadcast(broadcastId);
  return {
    success: true,
    broadcastId,
    status: "abandoned",
    continue: false,
    message: "Broadcast abandoned. Start a new broadcast to send again.",
  };
}

export async function abandonBroadcastAction(
  _prevState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const auth = await requireAdminSession();
  if (!auth.ok) return auth.state;
  try {
    return await abandonBroadcastImpl(auth.session, formData);
  } catch (error) {
    const failure = actionFailure("broadcast abandon", error, "admin");
    return { success: false, error: failure.error };
  }
}
