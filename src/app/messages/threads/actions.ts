"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  createGroupThreadSnapshot,
  createStandaloneThread,
  getInboxItem,
  getOutboxItem,
  sendGroupThreadSelectedSubset,
  sendGroupThreadSnapshotReply,
  sendStandaloneThreadReply,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
  groupSendBudget,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { resolveMessageRecipientUsernames } from "@/lib/message-recipients";
import {
  NOT_FOUND_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  THREAD_EXISTS_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  parseConversationContentForm,
  singleFormString,
} from "@/app/messages/conversation-form";

export interface ThreadActionState {
  success: boolean;
  error?: string;
  message?: string;
  regenerateKey?: boolean;
}

async function requireSession(): Promise<
  | { ok: true; token: string; user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> }
  | { ok: false; state: ThreadActionState }
> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { ok: false, state: { success: false, error: SESSION_EXPIRED_MESSAGE } };
  }
  return { ok: true, token, user };
}

async function loadLimits() {
  try {
    return await getMessageRuntimeLimits();
  } catch (error) {
    if (error instanceof MessageRuntimeLimitError) {
      throw new MessageServiceError({
        source: "message",
        status: 0,
        code: "invalid_response",
      });
    }
    throw error;
  }
}

function optionalSingleString(
  formData: FormData,
  name: string,
): { ok: true; value?: string } | { ok: false } {
  const values = formData.getAll(name);
  if (values.length === 0) return { ok: true };
  if (values.length !== 1 || typeof values[0] !== "string") return { ok: false };
  return { ok: true, value: values[0] };
}

function isVisibleRef(value: string): boolean {
  if (value.length < 1 || value.length > 128) return false;
  return Array.from(value).every((ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch));
}

export async function startThreadAction(
  _prevState: ThreadActionState | null,
  formData: FormData,
): Promise<ThreadActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const rootMessageId = singleFormString(formData, "rootMessageId");
  if (rootMessageId === null || !isVisibleRef(rootMessageId)) {
    return { success: false, error: NOT_FOUND_MESSAGE };
  }
  const threadScope = singleFormString(formData, "threadScope");
  if (threadScope !== "group" && threadScope !== "standalone") {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  const labelField = optionalSingleString(formData, "threadLabel");
  if (!labelField.ok) {
    return { success: false, error: "Thread choice was invalid." };
  }
  const rawLabel = labelField.value?.trim() ?? "";
  const threadLabel = rawLabel === "" ? undefined : rawLabel;
  if (threadLabel !== undefined) {
    const catalog = getMessageLabelCatalog();
    if (!catalog.threads.some((thread) => thread.label === threadLabel)) {
      return { success: false, error: "Choose a configured thread label." };
    }
  }

  let result;
  try {
    const limits = await loadLimits();
    const budget = groupSendBudget(limits);
    const createInput = {
      ...parsed.content,
      rootMessageId,
      ...(threadLabel === undefined ? {} : { label: threadLabel }),
    };
    result =
      threadScope === "group"
        ? await createGroupThreadSnapshot(session.token, budget.maxRecipients, createInput)
        : await createStandaloneThread(session.token, budget.maxRecipients, createInput);
  } catch (error) {
    if (error instanceof MessageServiceError && error.code === "thread_exists") {
      revalidatePath(`/messages/${encodeURIComponent(rootMessageId)}`);
      let existingThreadId: string | undefined;
      try {
        const detail = await getInboxItem(session.token, rootMessageId);
        existingThreadId = detail.message.threadId;
      } catch {
        existingThreadId = undefined;
      }
      if (!existingThreadId) {
        try {
          const outbox = await getOutboxItem(session.token, rootMessageId);
          existingThreadId = outbox.message.threadId;
        } catch {
          existingThreadId = undefined;
        }
      }
      if (existingThreadId) {
        redirect(`/messages/threads/${encodeURIComponent(existingThreadId)}`);
      }
      return { success: false, error: THREAD_EXISTS_MESSAGE };
    }
    const failure = actionFailure("thread create", error, "send");
    return {
      success: false,
      error: failure.error,
      ...(failure.regenerateKey ? { regenerateKey: true } : {}),
    };
  }

  const threadId = result.thread?.id;
  if (!threadId) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  revalidatePath("/messages");
  revalidatePath(`/messages/${encodeURIComponent(rootMessageId)}`);
  revalidatePath(`/messages/threads/${encodeURIComponent(threadId)}`);
  revalidatePath(`/messages/outbox/${encodeURIComponent(result.message.id)}`);
  redirect(`/messages/threads/${encodeURIComponent(threadId)}`);
}

export async function sendThreadReplyAction(
  _prevState: ThreadActionState | null,
  formData: FormData,
): Promise<ThreadActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const threadId = singleFormString(formData, "threadId");
  if (threadId === null || !isVisibleRef(threadId)) {
    return { success: false, error: NOT_FOUND_MESSAGE };
  }
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  const threadScope = singleFormString(formData, "threadScope");
  if (threadScope !== "group" && threadScope !== "standalone") {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const scope = singleFormString(formData, "scope");
  if (scope !== "all" && scope !== "specific") {
    return { success: false, error: "Choose who should receive this reply." };
  }
  const replyField = optionalSingleString(formData, "replyToMessageId");
  if (!replyField.ok) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const rawReplyTo = replyField.value?.trim() ?? "";
  const replyToMessageId = rawReplyTo === "" ? undefined : rawReplyTo;
  if (replyToMessageId !== undefined && !isVisibleRef(replyToMessageId)) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }

  let recipients: string[] | undefined;
  try {
    const limits = await loadLimits();
    if (scope === "specific") {
      const rawValues = formData.getAll("recipients");
      if (rawValues.length === 0) {
        return { success: false, error: "Select at least one member." };
      }
      if (rawValues.some((value) => typeof value !== "string")) {
        return { success: false, error: "Some selected members are not available." };
      }
      const usernames = rawValues as string[];
      if (usernames.length > limits.maxGroupBatchRecipients) {
        return { success: false, error: "Too many selected members for one reply." };
      }
      const resolved = await resolveMessageRecipientUsernames(usernames);
      if (resolved.rejected.length > 0 || resolved.resolved.length === 0) {
        return { success: false, error: "Some selected members are not available." };
      }
      if (resolved.resolved.some((recipient) => recipient.authSub === session.user.sub)) {
        return { success: false, error: "You cannot select yourself as a recipient." };
      }
      recipients = resolved.resolved.map((recipient) => recipient.authSub);
    } else if (formData.getAll("recipients").length > 0) {
      return { success: false, error: "Recipient scope choice was invalid." };
    }

    const budget = groupSendBudget(limits);
    const replyInput = {
      ...parsed.content,
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      ...(recipients === undefined ? {} : { recipients }),
    };
    const result =
      threadScope === "group"
        ? scope === "specific"
          ? await sendGroupThreadSelectedSubset(
              session.token,
              budget.maxRecipients,
              threadId,
              replyInput,
            )
          : await sendGroupThreadSnapshotReply(
              session.token,
              budget.maxRecipients,
              threadId,
              replyInput,
            )
        : await sendStandaloneThreadReply(
            session.token,
            budget.maxRecipients,
            threadId,
            replyInput,
          );
    revalidatePath(`/messages/threads/${encodeURIComponent(threadId)}`);
    revalidatePath(`/messages/outbox/${encodeURIComponent(result.message.id)}`);
    const groupId = result.thread?.groupId;
    if (groupId) {
      revalidatePath(`/messages/groups/${encodeURIComponent(groupId)}`);
    }
    return { success: true, message: "Reply sent.", regenerateKey: true };
  } catch (error) {
    const failure = actionFailure("thread reply", error, "send");
    return {
      success: false,
      error: failure.error,
      ...(failure.regenerateKey ? { regenerateKey: true } : {}),
    };
  }
}
