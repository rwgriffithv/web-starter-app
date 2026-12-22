"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import { listUsers } from "@/lib/auth-client";
import type {
  AudienceMetadata,
  ConversationContentInput,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
} from "@/lib/message-groups";
import {
  MESSAGE_BROADCAST_MAX_WINDOW_PAGES,
  broadcastAudienceClientKey,
  broadcastIdempotencyKey,
  broadcastPageLimit,
  broadcastTerminalReason,
  findBroadcastRecord,
  isBroadcastId,
  isBroadcastRecordOwner,
  isShortAuthPage,
  isTerminalBroadcastStatus,
  newBroadcastId,
  newBroadcastRecord,
  readBroadcastRecords,
  saveBroadcastRecord,
  splitAudienceBatches,
  truncateBroadcastError,
  updateBroadcastRecord,
  type BroadcastRecordPatch,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
import {
  addBroadcastAudienceEntries,
  broadcastAudienceContext,
  cleanupTerminalBroadcastRecord,
  createBroadcastAudience,
  deleteBroadcastAudience,
  fetchBroadcastAudience,
  isTransientBroadcastError,
  reconcileBroadcastSent,
  sealBroadcastAudience,
  sendBroadcastAudience,
  sweepTerminalBroadcastAudiences,
  type AudienceServiceContext,
} from "@/lib/message-audiences";
import { isMessageEligibleUser } from "@/lib/message-recipients";
import {
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
  messageActionErrorMessage,
} from "@/app/messages/error-message";
import { singleFormString } from "@/app/messages/conversation-form";

export interface BroadcastActionState {
  success: boolean;
  error?: string;
  message?: string;
  broadcastId?: string;
}

const BROADCAST_PATH = "/admin/messages/broadcast";

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function terminalError(record: MessageBroadcastRecord): BroadcastActionState {
  return {
    success: false,
    broadcastId: record.broadcastId,
    error:
      broadcastTerminalReason(record) ??
      "This broadcast is finished. Start a new broadcast to send again.",
  };
}

function recordUnavailable(broadcastId: string): BroadcastActionState {
  return {
    success: false,
    broadcastId,
    error: "This broadcast record is not available. Start a new broadcast.",
  };
}

function nonOwnerRecord(broadcastId: string): BroadcastActionState {
  return {
    success: false,
    broadcastId,
    error: "Only the admin who started this broadcast can continue or clean it up.",
  };
}

function revalidateSentRecord(record: MessageBroadcastRecord): void {
  revalidatePath(BROADCAST_PATH);
  if (record.messageId !== undefined) {
    revalidatePath("/messages/outbox");
    revalidatePath(`/messages/outbox/${encodeURIComponent(record.messageId)}`);
  }
}

async function requireAdminSession(): Promise<
  | {
      ok: true;
      token: string;
      user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
    }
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
  return { ok: true, token, user };
}

async function loadLimits(): Promise<
  | { ok: true; limits: Awaited<ReturnType<typeof getMessageRuntimeLimits>> }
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

async function stopBroadcastWithReason(
  broadcastId: string,
  reason: string,
  now: number,
  context: AudienceServiceContext | null = null,
  options: { clearAudienceId?: boolean } = {},
): Promise<BroadcastActionState> {
  const safe = truncateBroadcastError(reason);
  const updated = updateBroadcastRecord(
    broadcastId,
    {
      status: "stopped",
      lastError: safe,
      ...(options.clearAudienceId ? { audienceId: null } : {}),
    },
    now,
    { allowedStatuses: ["scanning"] },
  );
  revalidatePath(BROADCAST_PATH);
  if (updated === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return recordUnavailable(broadcastId);
  }
  if (context !== null && updated.audienceId !== undefined) {
    const cleanup = await cleanupTerminalBroadcastRecord(context, updated, now);
    const finalRecord = cleanup.record ?? updated;
    revalidateSentRecord(finalRecord);
    if (finalRecord.status === "sent") return terminalError(finalRecord);
    if (cleanup.kind === "retained") {
      return {
        success: false,
        broadcastId,
        error: `${safe} Start a new broadcast to send again. Pending audience cleanup will retry.`,
      };
    }
  }
  return {
    success: false,
    broadcastId,
    error: `${safe} Start a new broadcast to send again.`,
  };
}

async function stopBroadcast(
  broadcastId: string,
  error: unknown,
  now: number,
  operation: string,
  context: AudienceServiceContext | null,
): Promise<BroadcastActionState> {
  console.warn(`[server] broadcast stopped: operation=${operation}`);
  const message = messageActionErrorMessage(error, "default");
  return stopBroadcastWithReason(
    broadcastId,
    message || "The broadcast stopped because an operation failed.",
    now,
    context,
  );
}

function reconcileSentRecord(
  broadcastId: string,
  now: number,
  audience: AudienceMetadata,
  fallbackTarget: number,
): BroadcastActionState {
  const updated = reconcileBroadcastSent(broadcastId, audience, now);
  const record = updated ?? findBroadcastRecord(broadcastId, readBroadcastRecords(now));
  if (record === null) return recordUnavailable(broadcastId);
  revalidateSentRecord(record);
  if (record.status !== "sent") {
    if (isTerminalBroadcastStatus(record.status)) return terminalError(record);
    return {
      success: false,
      broadcastId,
      error: "This broadcast changed in another session. Reload and try again.",
    };
  }
  const target = audience.targetCount ?? fallbackTarget;
  if (audience.messageId === undefined) {
    return {
      success: true,
      broadcastId,
      message: "This broadcast was already sent; its message is no longer available.",
    };
  }
  return {
    success: true,
    broadcastId,
    message: `Broadcast sent to ${target} recipient(s).`,
  };
}

async function finishNoRecipients(
  broadcastId: string,
  now: number,
  context: AudienceServiceContext,
): Promise<BroadcastActionState> {
  const updated = updateBroadcastRecord(
    broadcastId,
    { status: "no_recipients" },
    now,
    { allowedStatuses: ["scanning"] },
  );
  if (updated === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return recordUnavailable(broadcastId);
  }
  revalidatePath(BROADCAST_PATH);
  if (updated.audienceId !== undefined) {
    const cleanup = await cleanupTerminalBroadcastRecord(context, updated, now);
    const finalRecord = cleanup.record ?? updated;
    revalidateSentRecord(finalRecord);
    if (finalRecord.status === "sent") return terminalError(finalRecord);
    if (cleanup.kind === "retained") {
      return {
        success: false,
        broadcastId,
        error:
          "No eligible recipients were found, but audience cleanup could not be completed. Try starting a new broadcast to retry cleanup.",
      };
    }
  }
  return {
    success: true,
    broadcastId,
    message: "No eligible recipients were found; no message was sent.",
  };
}

function updateRecordOrExplain(
  broadcastId: string,
  patch: BroadcastRecordPatch,
  now: number,
): { ok: true; record: MessageBroadcastRecord } | { ok: false; state: BroadcastActionState } {
  const updated = updateBroadcastRecord(broadcastId, patch, now, {
    allowedStatuses: ["scanning"],
  });
  if (updated !== null) return { ok: true, record: updated };
  const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
  if (current === null) {
    return { ok: false, state: recordUnavailable(broadcastId) };
  }
  if (isTerminalBroadcastStatus(current.status)) {
    return { ok: false, state: terminalError(current) };
  }
  return {
    ok: false,
    state: {
      success: false,
      broadcastId,
      error: "This broadcast changed in another session. Reload and try again.",
    },
  };
}

async function ensureAudience(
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
      console.warn("[server] broadcast audience create failed; record stays resumable");
      const failure = actionFailure("broadcast audience create", error, "send");
      return {
        ok: false,
        state: { success: false, broadcastId: record.broadcastId, error: failure.error },
      };
    }
    return {
      ok: false,
      state: await stopBroadcast(
        record.broadcastId,
        error,
        now,
        "audience create",
        context,
      ),
    };
  }
  const saved = updateRecordOrExplain(
    record.broadcastId,
    { audienceId: created.audience.id },
    now,
  );
  if (!saved.ok) return saved;
  return { ok: true, record: saved.record, audienceId: created.audience.id };
}

async function reconcileFailedSend(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  audienceId: string,
  sendError: unknown,
  now: number,
): Promise<BroadcastActionState> {
  const broadcastId = record.broadcastId;
  const fetched = await fetchBroadcastAudience(context, audienceId);
  if (fetched.kind === "found") {
    const audience = fetched.audience;
    if (audience.kind === "explicit" && audience.state === "sent") {
      return reconcileSentRecord(broadcastId, now, audience, record.entryCount);
    }
    if (
      audience.kind === "explicit" &&
      audience.state === "sealed" &&
      (audience.targetCount ?? 0) === 0
    ) {
      return finishNoRecipients(broadcastId, now, context);
    }
  }
  if (fetched.kind === "not_found") {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast audience is no longer available; start a new broadcast to send again.",
      now,
      null,
      { clearAudienceId: true },
    );
  }
  return stopBroadcast(broadcastId, sendError, now, "message send", context);
}

async function sendBroadcast(
  context: AudienceServiceContext,
  record: MessageBroadcastRecord,
  audienceId: string,
  now: number,
  targetCount: number,
): Promise<BroadcastActionState> {
  const broadcastId = record.broadcastId;
  const input: ConversationContentInput = {
    kind: "demo_note",
    subject: "Admin broadcast",
    body: "An administrative broadcast was sent to all eligible users.",
    idempotencyKey: broadcastIdempotencyKey(broadcastId),
    forwardToEmail: false,
  };
  let result;
  try {
    result = await sendBroadcastAudience(context, audienceId, input);
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      console.warn("[server] broadcast message send failed; record stays resumable");
      const failure = actionFailure("broadcast message send", error, "send");
      return { success: false, broadcastId, error: failure.error };
    }
    return reconcileFailedSend(context, record, audienceId, error, now);
  }

  const messageId = result.message.id;
  const sentTarget = result.fanout?.targetCount ?? targetCount;
  const updated = updateBroadcastRecord(
    broadcastId,
    {
      status: "sent",
      audienceId: null,
      lastError: null,
      messageId,
    },
    now,
    { allowedStatuses: ["scanning"] },
  );
  revalidatePath(BROADCAST_PATH);
  revalidatePath("/messages/outbox");
  revalidatePath(`/messages/outbox/${encodeURIComponent(messageId)}`);
  if (updated === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current?.status === "sent" && current.messageId === messageId) {
      return {
        success: true,
        broadcastId,
        message: `Broadcast sent to ${sentTarget} recipient(s).`,
      };
    }
    if (current !== null) return terminalError(current);
    return recordUnavailable(broadcastId);
  }
  return {
    success: true,
    broadcastId,
    message: `Broadcast sent to ${sentTarget} recipient(s).`,
  };
}

export async function startBroadcastAction(
  _prevState: BroadcastActionState | null,
  _formData: FormData,
): Promise<BroadcastActionState> {
  const session = await requireAdminSession();
  if (!session.ok) return session.state;
  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const limits = limitsResult.limits;
  const context = broadcastAudienceContext(session.token, session.user.sub, limits);
  const now = nowSeconds();

  const sweep = await sweepTerminalBroadcastAudiences(context, now);
  if (!sweep.ok) {
    console.warn("[server] broadcast cleanup sweep failed; refusing to create a new audience");
    revalidatePath(BROADCAST_PATH);
    const failure = actionFailure("broadcast cleanup sweep", sweep.error, "send");
    return { success: false, error: failure.error };
  }
  if (sweep.cleared > 0 || sweep.reconciledSent > 0) {
    revalidatePath(BROADCAST_PATH);
  }

  const broadcastId = newBroadcastId();
  const record = newBroadcastRecord(broadcastId, session.user.sub, now);
  saveBroadcastRecord(record, now);

  let created;
  try {
    created = await createBroadcastAudience(context, {
      clientKey: broadcastAudienceClientKey(broadcastId),
    });
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      revalidatePath(BROADCAST_PATH);
      const failure = actionFailure("broadcast audience create", error, "send");
      return { success: false, broadcastId, error: failure.error };
    }
    return stopBroadcast(broadcastId, error, now, "audience create", context);
  }

  const saved = updateBroadcastRecord(
    broadcastId,
    { audienceId: created.audience.id },
    now,
    { allowedStatuses: ["scanning"] },
  );
  if (saved === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return recordUnavailable(broadcastId);
  }
  revalidatePath(BROADCAST_PATH);
  redirect(`${BROADCAST_PATH}?broadcast=${encodeURIComponent(broadcastId)}`);
}

export async function advanceBroadcastAction(
  _prevState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const session = await requireAdminSession();
  if (!session.ok) return session.state;
  const broadcastId = singleFormString(formData, "broadcastId");
  if (broadcastId === null || !isBroadcastId(broadcastId)) {
    return { success: false, error: "Start a new broadcast to continue." };
  }
  const now = nowSeconds();
  let record = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
  if (record === null) {
    return recordUnavailable(broadcastId);
  }
  if (!isBroadcastRecordOwner(record, session.user.sub)) {
    return nonOwnerRecord(broadcastId);
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalError(record);

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const limits = limitsResult.limits;
  const context = broadcastAudienceContext(session.token, session.user.sub, limits);

  const ensured = await ensureAudience(context, record, now);
  if (!ensured.ok) return ensured.state;
  record = ensured.record;
  const audienceId = ensured.audienceId;

  const fetched = await fetchBroadcastAudience(context, audienceId);
  if (fetched.kind === "not_found") {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast audience is no longer available; start a new broadcast to send again.",
      now,
      null,
      { clearAudienceId: true },
    );
  }
  if (fetched.kind === "failed") {
    if (isTransientBroadcastError(fetched.error)) {
      console.warn("[server] broadcast audience lookup failed; record stays resumable");
      const failure = actionFailure("broadcast audience lookup", fetched.error, "send");
      return { success: false, broadcastId, error: failure.error };
    }
    return stopBroadcast(broadcastId, fetched.error, now, "audience lookup", context);
  }

  const audience = fetched.audience;
  if (audience.kind !== "explicit") {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast audience metadata was invalid; start a new broadcast to send again.",
      now,
      context,
    );
  }
  if (audience.state === "sent") {
    return reconcileSentRecord(broadcastId, now, audience, record.entryCount);
  }
  if (audience.entryCount !== undefined && audience.entryCount !== record.entryCount) {
    const synced = updateRecordOrExplain(
      broadcastId,
      { entryCount: audience.entryCount },
      now,
    );
    if (!synced.ok) return synced.state;
    record = synced.record;
  }
  if (audience.state === "sealed") {
    const targetCount = audience.targetCount ?? 0;
    if (targetCount === 0) return finishNoRecipients(broadcastId, now, context);
    return sendBroadcast(context, record, audienceId, now, targetCount);
  }

  const pageLimit = broadcastPageLimit(limits.maxGroupBatchRecipients);
  const eligibleSubs: string[] = [];
  const seenSubs = new Set<string>();
  let pagesScanned = 0;
  let complete = false;
  let observedTotal: number | undefined;

  for (let pageIndex = 0; pageIndex < MESSAGE_BROADCAST_MAX_WINDOW_PAGES; pageIndex += 1) {
    const offset = record.authOffset + pagesScanned * pageLimit;
    let page;
    try {
      page = await listUsers(pageLimit, offset);
    } catch (error) {
      console.warn(
        `[server] broadcast auth scan failed: source=${error instanceof Error ? error.name : "unknown"}`,
      );
      return {
        success: false,
        broadcastId,
        error: "The broadcast could not scan users right now. Try again shortly.",
      };
    }
    if (observedTotal === undefined) {
      observedTotal = page.total;
      if (record.authTotal !== undefined && record.authTotal !== observedTotal) {
        return stopBroadcastWithReason(
          broadcastId,
          "The user list changed during the scan, so accounts could be skipped; start a new broadcast.",
          now,
          context,
        );
      }
    } else if (page.total !== observedTotal) {
      return stopBroadcastWithReason(
        broadcastId,
        "The user list changed during the scan, so accounts could be skipped; start a new broadcast.",
        now,
        context,
      );
    }
    pagesScanned += 1;
    for (const item of page.items) {
      if (item.sub === record.excludeAuthSub) continue;
      if (!isMessageEligibleUser(item, now)) continue;
      if (seenSubs.has(item.sub)) continue;
      seenSubs.add(item.sub);
      eligibleSubs.push(item.sub);
    }
    if (isShortAuthPage(page.items.length, pageLimit)) {
      complete = true;
      break;
    }
  }

  let latestEntryCount = record.entryCount;
  let addedCount = 0;
  const batches = splitAudienceBatches(eligibleSubs, limits.maxGroupBatchRecipients);
  for (const batch of batches) {
    try {
      const entries = await addBroadcastAudienceEntries(context, audienceId, batch);
      latestEntryCount = entries.entryCount;
      addedCount += entries.added;
    } catch (error) {
      if (isTransientBroadcastError(error)) {
        console.warn("[server] broadcast audience entries failed; record stays resumable");
        const failure = actionFailure("broadcast audience entries", error, "send");
        return { success: false, broadcastId, error: failure.error };
      }
      return stopBroadcast(broadcastId, error, now, "audience entries", context);
    }
  }

  const updated = updateRecordOrExplain(
    broadcastId,
    {
      authOffset: record.authOffset + pagesScanned * pageLimit,
      eligibleCount: record.eligibleCount + eligibleSubs.length,
      entryCount: latestEntryCount,
      ...(observedTotal === undefined ? {} : { authTotal: observedTotal }),
    },
    now,
  );
  if (!updated.ok) return updated.state;
  record = updated.record;

  if (!complete) {
    revalidatePath(BROADCAST_PATH);
    return {
      success: true,
      broadcastId,
      message: `Scanned ${pagesScanned} auth page(s); added ${addedCount} eligible member(s). Continue scanning.`,
    };
  }

  let sealed: AudienceMetadata;
  try {
    sealed = await sealBroadcastAudience(context, audienceId);
  } catch (error) {
    if (isTransientBroadcastError(error)) {
      console.warn("[server] broadcast audience seal failed; record stays resumable");
      const failure = actionFailure("broadcast audience seal", error, "send");
      return { success: false, broadcastId, error: failure.error };
    }
    return stopBroadcast(broadcastId, error, now, "audience seal", context);
  }
  if (sealed.kind !== "explicit") {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast audience metadata was invalid; start a new broadcast to send again.",
      now,
      context,
    );
  }
  if (sealed.state === "sent") {
    return reconcileSentRecord(broadcastId, now, sealed, record.entryCount);
  }
  if (sealed.state !== "sealed") {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast audience could not be sealed; start a new broadcast to send again.",
      now,
      context,
    );
  }
  if (sealed.entryCount !== undefined && sealed.entryCount !== record.entryCount) {
    const synced = updateRecordOrExplain(
      broadcastId,
      { entryCount: sealed.entryCount },
      now,
    );
    if (!synced.ok) return synced.state;
    record = synced.record;
  }
  const targetCount = sealed.targetCount ?? 0;
  if (targetCount === 0) return finishNoRecipients(broadcastId, now, context);
  revalidatePath(BROADCAST_PATH);
  return sendBroadcast(context, record, audienceId, now, targetCount);
}

export async function abandonBroadcastAction(
  _prevState: BroadcastActionState | null,
  formData: FormData,
): Promise<BroadcastActionState> {
  const session = await requireAdminSession();
  if (!session.ok) return session.state;
  const broadcastId = singleFormString(formData, "broadcastId");
  if (broadcastId === null || !isBroadcastId(broadcastId)) {
    return { success: false, error: "Start a new broadcast to continue." };
  }
  const now = nowSeconds();
  const record = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
  if (record === null) {
    return recordUnavailable(broadcastId);
  }
  if (!isBroadcastRecordOwner(record, session.user.sub)) {
    return nonOwnerRecord(broadcastId);
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalError(record);

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const context = broadcastAudienceContext(session.token, session.user.sub, limitsResult.limits);

  const markAbandoned = (
    clearAudience: boolean,
    message?: string,
  ): BroadcastActionState | null => {
    const abandoned = updateBroadcastRecord(
      broadcastId,
      {
        status: "abandoned",
        ...(clearAudience ? { audienceId: null } : {}),
      },
      now,
      { allowedStatuses: ["scanning"] },
    );
    revalidatePath(BROADCAST_PATH);
    if (abandoned !== null) {
      return {
        success: true,
        broadcastId,
        message: message ?? "Broadcast abandoned. Start a new broadcast to send again.",
      };
    }
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return recordUnavailable(broadcastId);
  };

  if (record.audienceId === undefined) {
    return markAbandoned(true) ?? recordUnavailable(broadcastId);
  }
  const audienceId = record.audienceId;
  const fetched = await fetchBroadcastAudience(context, audienceId);
  if (fetched.kind === "failed") {
    console.warn("[server] broadcast abandon audience lookup failed; record stays resumable");
    const failure = actionFailure("broadcast abandon audience lookup", fetched.error, "send");
    return { success: false, broadcastId, error: failure.error };
  }
  if (fetched.kind === "found" && fetched.audience.state === "sent") {
    return reconcileSentRecord(broadcastId, now, fetched.audience, record.entryCount);
  }
  if (fetched.kind === "not_found") {
    return markAbandoned(true) ?? recordUnavailable(broadcastId);
  }

  const deleted = await deleteBroadcastAudience(context, audienceId);
  if (deleted.kind === "sent") {
    return reconcileSentRecord(broadcastId, now, deleted.audience, record.entryCount);
  }
  if (deleted.kind === "deleted" || deleted.kind === "not_found") {
    return markAbandoned(true) ?? recordUnavailable(broadcastId);
  }

  return (
    markAbandoned(
      false,
      "Broadcast abandoned. Pending audience cleanup will retry before the next broadcast.",
    ) ?? recordUnavailable(broadcastId)
  );
}
