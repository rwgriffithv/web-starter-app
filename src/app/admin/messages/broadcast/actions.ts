"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken, isAdmin } from "@/lib/auth";
import { listUsers } from "@/lib/auth-client";
import {
  MessageServiceError,
  batchGroupMembers,
  createGroup,
  deleteGroup,
  getGroup,
  sendGroupMessage,
  type GroupManageGrant,
  type GroupReadScope,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
  groupManageGrantSpec,
  groupSendBudget,
  isBroadcastGroupMetadata,
  isBroadcastId,
  newBroadcastId,
} from "@/lib/message-groups";
import {
  MESSAGE_BROADCAST_MAX_WINDOW_PAGES,
  broadcastIdempotencyKey,
  broadcastPageLimit,
  broadcastTerminalReason,
  findBroadcastRecord,
  isShortAuthPage,
  isTerminalBroadcastStatus,
  newBroadcastRecord,
  readBroadcastRecords,
  saveBroadcastRecord,
  splitMembershipBatches,
  truncateBroadcastError,
  updateBroadcastRecord,
  type MessageBroadcastRecord,
} from "@/lib/message-broadcasts";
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

function stopBroadcastWithReason(
  broadcastId: string,
  reason: string,
  now: number,
): BroadcastActionState {
  const safe = truncateBroadcastError(reason);
  const updated = updateBroadcastRecord(
    broadcastId,
    { status: "stopped", lastError: safe },
    now,
    { allowedStatuses: ["scanning"] },
  );
  revalidatePath(BROADCAST_PATH);
  if (updated === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return {
      success: false,
      broadcastId,
      error: "This broadcast record is not available. Start a new broadcast.",
    };
  }
  return {
    success: false,
    broadcastId,
    error: `${safe} Start a new broadcast to send again.`,
  };
}

function stopBroadcast(
  broadcastId: string,
  error: unknown,
  now: number,
  operation: string,
): BroadcastActionState {
  console.warn(`[server] broadcast stopped: operation=${operation}`);
  const message = messageActionErrorMessage(error, "default");
  return stopBroadcastWithReason(
    broadcastId,
    message || "The broadcast stopped because an operation failed.",
    now,
  );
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

export async function startBroadcastAction(
  _prevState: BroadcastActionState | null,
  _formData: FormData,
): Promise<BroadcastActionState> {
  const session = await requireAdminSession();
  if (!session.ok) return session.state;
  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const limits = limitsResult.limits;
  const now = nowSeconds();
  const broadcastId = newBroadcastId();
  const record = newBroadcastRecord(broadcastId, now);
  saveBroadcastRecord(record, now);

  const grant = groupManageGrantSpec(session.user.role, limits);
  let created;
  try {
    created = await createGroup(session.token, grant, {
      label: record.label,
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "owners",
      memberLimit: limits.maxGroupMembers,
    });
  } catch (error) {
    return stopBroadcast(broadcastId, error, now, "group create");
  }
  if (!created.created) {
    return stopBroadcastWithReason(
      broadcastId,
      "The reserved broadcast label collided with an existing group; start a new broadcast.",
      now,
    );
  }
  updateBroadcastRecord(broadcastId, { groupId: created.group.id }, now);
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
    return {
      success: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    };
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalError(record);

  const limitsResult = await loadLimits();
  if (!limitsResult.ok) return limitsResult.state;
  const limits = limitsResult.limits;
  const grant: GroupManageGrant = groupManageGrantSpec(session.user.role, limits);
  const readScope: GroupReadScope = "all";
  let groupId = record.groupId;

  if (groupId === undefined) {
    let created;
    try {
      created = await createGroup(session.token, grant, {
        label: record.label,
        kind: "list",
        postPolicy: "owners",
        memberVisibility: "owners",
        memberLimit: limits.maxGroupMembers,
      });
    } catch (error) {
      return stopBroadcast(broadcastId, error, now, "group create");
    }
    if (!created.created) {
      return stopBroadcastWithReason(
        broadcastId,
        "The reserved broadcast label collided with an existing group; start a new broadcast.",
        now,
      );
    }
    groupId = created.group.id;
    const saved = updateBroadcastRecord(broadcastId, { groupId }, now, {
      allowedStatuses: ["scanning"],
    });
    if (saved === null) {
      return {
        success: false,
        error: "This broadcast record could not be updated. Start a new broadcast.",
      };
    }
    record = saved;
  }

  try {
    const group = (await getGroup(session.token, readScope, groupId)).group;
    if (
      group.label !== record.label ||
      group.deletedAt !== undefined ||
      !isBroadcastGroupMetadata(group)
    ) {
      return stopBroadcastWithReason(
        broadcastId,
        "The broadcast group no longer matches its reserved configuration; start a new broadcast.",
        now,
      );
    }
    if (group.role === null) {
      // The membership-count verification assumes the scanning admin is one of
      // the group's members; a non-member scan would double-count the owner.
      return {
        success: false,
        broadcastId,
        error: "Join the broadcast group before continuing this broadcast.",
      };
    }
  } catch (error) {
    return stopBroadcast(broadcastId, error, now, "group verify");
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
        );
      }
    } else if (page.total !== observedTotal) {
      return stopBroadcastWithReason(
        broadcastId,
        "The user list changed during the scan, so accounts could be skipped; start a new broadcast.",
        now,
      );
    }
    pagesScanned += 1;
    for (const item of page.items) {
      if (item.sub === session.user.sub) continue;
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

  const batches = splitMembershipBatches(eligibleSubs, limits.maxGroupBatchRecipients);
  for (const batch of batches) {
    try {
      await batchGroupMembers(session.token, grant, groupId, { add: batch });
    } catch (error) {
      return stopBroadcast(broadcastId, error, now, "membership batch");
    }
  }

  const newOffset = record.authOffset + pagesScanned * pageLimit;
  const newEligibleCount = record.eligibleCount + eligibleSubs.length;
  const updated = updateBroadcastRecord(
    broadcastId,
    {
      authOffset: newOffset,
      eligibleCount: newEligibleCount,
      ...(observedTotal === undefined ? {} : { authTotal: observedTotal }),
    },
    now,
    { allowedStatuses: ["scanning"] },
  );
  if (updated === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null && isTerminalBroadcastStatus(current.status)) {
      return terminalError(current);
    }
    return {
      success: false,
      error: "This broadcast changed in another session. Reload and try again.",
    };
  }
  record = updated;

  if (!complete) {
    revalidatePath(BROADCAST_PATH);
    return {
      success: true,
      broadcastId,
      message: `Scanned ${pagesScanned} auth page(s); added ${eligibleSubs.length} eligible member(s). Continue scanning.`,
    };
  }

  let verifiedGroup;
  try {
    verifiedGroup = (await getGroup(session.token, readScope, groupId)).group;
  } catch (error) {
    return stopBroadcast(broadcastId, error, now, "member count verification");
  }
  const memberCount = verifiedGroup.memberCount;
  if (memberCount === undefined || memberCount !== 1 + newEligibleCount) {
    return stopBroadcastWithReason(
      broadcastId,
      "The broadcast membership count did not match the scanned eligible users; start a new broadcast.",
      now,
    );
  }
  const targetCount = memberCount - 1;
  if (newEligibleCount === 0 || targetCount === 0) {
    const finished = updateBroadcastRecord(
      broadcastId,
      { status: "no_recipients" },
      now,
      { allowedStatuses: ["scanning"] },
    );
    revalidatePath(BROADCAST_PATH);
    if (finished === null) {
      const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
      if (current !== null) return terminalError(current);
      return { success: false, broadcastId, error: "This broadcast record is not available." };
    }
    return {
      success: true,
      broadcastId,
      message: "No eligible recipients were found; no message was sent.",
    };
  }

  const budget = groupSendBudget(limits);
  try {
    const result = await sendGroupMessage(session.token, budget.maxRecipients, groupId, {
      kind: "demo_note",
      subject: "Admin broadcast",
      body: "An administrative broadcast was sent to all eligible users.",
      idempotencyKey: broadcastIdempotencyKey(broadcastId),
      forwardToEmail: false,
    });
    const recorded = updateBroadcastRecord(
      broadcastId,
      { status: "sent", messageId: result.message.id },
      now,
      { allowedStatuses: ["scanning"] },
    );
    revalidatePath(BROADCAST_PATH);
    revalidatePath("/messages/outbox");
    revalidatePath(`/messages/outbox/${encodeURIComponent(result.message.id)}`);
    if (recorded === null) {
      const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
      if (current?.status === "sent" && current.messageId === result.message.id) {
        return {
          success: true,
          broadcastId,
          message: `Broadcast sent to ${targetCount} recipient(s).`,
        };
      }
      if (current !== null) return terminalError(current);
      return { success: false, broadcastId, error: "This broadcast record is not available." };
    }
    return {
      success: true,
      broadcastId,
      message: `Broadcast sent to ${targetCount} recipient(s).`,
    };
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.code === "idempotency_conflict" || error.code === "idempotency_expired")
    ) {
      return stopBroadcast(broadcastId, error, now, "message send");
    }
    console.warn("[server] broadcast message send failed; record stays resumable");
    const failure = actionFailure("broadcast message send", error, "send");
    return {
      success: false,
      broadcastId,
      error: failure.error,
    };
  }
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
    return {
      success: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    };
  }
  if (isTerminalBroadcastStatus(record.status)) return terminalError(record);
  const abandoned = updateBroadcastRecord(
    broadcastId,
    { status: "abandoned" },
    now,
    { allowedStatuses: ["scanning"] },
  );
  if (abandoned === null) {
    const current = findBroadcastRecord(broadcastId, readBroadcastRecords(now));
    if (current !== null) return terminalError(current);
    return {
      success: false,
      error: "This broadcast record is not available. Start a new broadcast.",
    };
  }
  if (record.groupId !== undefined) {
    try {
      const limits = await getMessageRuntimeLimits();
      const grant = groupManageGrantSpec(session.user.role, limits);
      await deleteGroup(session.token, grant, record.groupId);
    } catch {
      // Best-effort group cleanup; the abandoned record still blocks resends.
    }
  }
  revalidatePath(BROADCAST_PATH);
  return {
    success: true,
    broadcastId,
    message: "Broadcast abandoned. Start a new broadcast to send again.",
  };
}
