"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  createThread,
  getGroup,
  getInboxItem,
  getOutboxItem,
  getThread,
  listGroupMessages,
  sendThreadReply,
  type Message,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  canPostInGroup,
  getMessageRuntimeLimits,
  groupSendBudget,
} from "@/lib/message-groups";
import { getMessageLabelCatalog } from "@/lib/message-labels";
import { moderationTextForPayload } from "@/lib/message-moderation";
import { getCryptoGroupWrapCoverage } from "@/lib/message-crypto-store";
import {
  assertEnvelopeForProtection,
  composeServerEnvelope,
  conversationNotificationPath,
  listAllGroupMembers,
  reservePreparedMessage,
  senderNameForUser,
  threadNotificationPath,
} from "@/lib/message-server";
import {
  CONTENT_PROTECTION_MISMATCH_MESSAGE,
  CONTENT_PROTECTION_UNSUPPORTED_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  optionalFormString,
  parseConversationContentForm,
  singleFormString,
} from "@/app/messages/conversation-form";
import type { MessageFormActionState } from "@/app/messages/action-state";

const THREAD_UNAVAILABLE_MESSAGE = "This thread or its root message is no longer available.";
const E2EE_WRAPS_INCOMPLETE_MESSAGE =
  "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.";

function isRedirectError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
  );
}

async function requireSession(): Promise<
  | { ok: true; token: string; user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> }
  | { ok: false; state: MessageFormActionState }
> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) return { ok: false, state: { success: false, error: SESSION_EXPIRED_MESSAGE } };
  return { ok: true, token, user };
}

async function loadLimits() {
  try {
    return await getMessageRuntimeLimits();
  } catch (error) {
    if (error instanceof MessageRuntimeLimitError) {
      throw new MessageServiceError({ source: "message", status: 0, code: "invalid_response" });
    }
    throw error;
  }
}

function fail(operation: string, error: unknown, context: "default" | "send" = "default"): MessageFormActionState {
  const failure = actionFailure(operation, error, context);
  return {
    success: false,
    error: failure.error,
    ...(failure.regenerateKey ? { regenerateKey: true } : {}),
  };
}

async function findGroupRootItem(
  token: string,
  scope: "member" | "all",
  groupId: string,
  rootMessageId: string,
) {
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await listGroupMessages(token, scope, groupId, {
      limit: 50,
      includeContent: true,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const match = result.messages.find((item) => item.message.id === rootMessageId);
    if (match) return match;
    if (result.nextCursor === undefined) return null;
    cursor = result.nextCursor;
  }
  return null;
}

function threadExistsState(threadId?: string): MessageFormActionState {
  return {
    success: false,
    error: "This message already has a thread.",
    ...(threadId === undefined ? {} : { threadId }),
  };
}

export async function createThreadAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const rootMessageId = singleFormString(formData, "rootMessageId");
  const surface = singleFormString(formData, "surface");
  const reference = singleFormString(formData, "reference");
  if (
    rootMessageId === null ||
    rootMessageId.length === 0 ||
    reference === null ||
    reference.length === 0 ||
    (surface !== "conversation" && surface !== "inbox" && surface !== "outbox")
  ) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const labelValue = optionalFormString(formData, "label");
  if (!labelValue.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  let label: string | undefined;
  if (labelValue.value !== undefined && labelValue.value.trim() !== "") {
    const candidate = labelValue.value.trim();
    if (!getMessageLabelCatalog().threads.some((thread) => thread.label === candidate)) {
      return { success: false, error: "Choose a configured thread label." };
    }
    label = candidate;
  }
  const replyToValue = optionalFormString(formData, "replyToMessageId");
  if (!replyToValue.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  const replyToMessageId =
    replyToValue.value === undefined || replyToValue.value.trim() === ""
      ? undefined
      : replyToValue.value.trim();
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };

  try {
    const limits = await loadLimits();
    let root: Message;
    let groupId: string | undefined;
    let effectiveProtection;
    let groupRole: "owner" | "member" | null = null;

    if (surface === "conversation") {
      groupId = reference;
      const group = (await getGroup(session.token, "member", groupId)).group;
      if (group.deletedAt !== undefined) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
      groupRole = group.role;
      if (
        groupRole === null ||
        !canPostInGroup({
          role: session.user.role,
          membershipRole: groupRole,
          postPolicy: group.postPolicy,
          isActiveMember: true,
        })
      ) {
        return { success: false, error: "You cannot post in this conversation." };
      }
      const item = await findGroupRootItem(session.token, "member", groupId, rootMessageId);
      if (!item) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
      if (item.thread?.id) return threadExistsState(item.thread.id);
      if (item.message.threadId !== undefined) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
      root = item.message;
      effectiveProtection = group.contentProtection;
    } else if (surface === "inbox") {
      const detail = await getInboxItem(session.token, reference);
      if (detail.message.id !== rootMessageId) {
        return { success: false, error: REQUEST_REJECTED_MESSAGE };
      }
      if (detail.message.threadId !== undefined) {
        return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
      }
      root = detail.message;
      groupId = detail.message.groupId;
      if (groupId) {
        const group = (await getGroup(session.token, "member", groupId)).group;
        if (group.deletedAt !== undefined) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
        groupRole = group.role;
        if (
          groupRole === null ||
          !canPostInGroup({
            role: session.user.role,
            membershipRole: groupRole,
            postPolicy: group.postPolicy,
            isActiveMember: true,
          })
        ) {
          return { success: false, error: "You cannot post in this conversation." };
        }
        const item = await findGroupRootItem(session.token, "member", groupId, rootMessageId);
        if (!item) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
        if (item.thread?.id) return threadExistsState(item.thread.id);
        effectiveProtection = group.contentProtection;
      } else {
        effectiveProtection = root.contentProtection;
      }
    } else {
      const detail = await getOutboxItem(session.token, reference);
      if (detail.message.id !== rootMessageId) {
        return { success: false, error: REQUEST_REJECTED_MESSAGE };
      }
      if (detail.message.threadId !== undefined) {
        return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
      }
      root = detail.message;
      groupId = detail.message.groupId;
      if (groupId) {
        const group = (await getGroup(session.token, "member", groupId)).group;
        if (group.deletedAt !== undefined) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
        groupRole = group.role;
        if (
          groupRole === null ||
          !canPostInGroup({
            role: session.user.role,
            membershipRole: groupRole,
            postPolicy: group.postPolicy,
            isActiveMember: true,
          })
        ) {
          return { success: false, error: "You cannot post in this conversation." };
        }
        const item = await findGroupRootItem(session.token, "member", groupId, rootMessageId);
        if (!item) return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
        if (item.thread?.id) return threadExistsState(item.thread.id);
        effectiveProtection = group.contentProtection;
      } else {
        if (detail.fanout?.audienceKind === "explicit") {
          return { success: false, error: "Thread replies are not available for this broadcast message." };
        }
        effectiveProtection = root.contentProtection;
      }
    }

    if (!effectiveProtection) return { success: false, error: CONTENT_PROTECTION_UNSUPPORTED_MESSAGE };
    if (parsed.content.contentProtection !== effectiveProtection) {
      return { success: false, error: CONTENT_PROTECTION_MISMATCH_MESSAGE };
    }
    if (effectiveProtection === "e2ee" && !groupId) {
      return { success: false, error: CONTENT_PROTECTION_UNSUPPORTED_MESSAGE };
    }
    let envelope: string;
    let moderationText: string | undefined;
    if (effectiveProtection === "e2ee") {
      const rawEnvelope = singleFormString(formData, "contentEnvelope");
      if (rawEnvelope === null || rawEnvelope === "") {
        return { success: false, error: "Encrypted thread reply needs an encrypted envelope." };
      }
      try {
        envelope = assertEnvelopeForProtection(rawEnvelope, "e2ee");
      } catch {
        return { success: false, error: "The encrypted message envelope is invalid." };
      }
      const roster = await listAllGroupMembers(session.token, "member", groupId!);
      if (!getCryptoGroupWrapCoverage(groupId!, roster).complete) {
        return { success: false, error: E2EE_WRAPS_INCOMPLETE_MESSAGE };
      }
    } else {
      if (formData.get("contentEnvelope") !== null) {
        return { success: false, error: REQUEST_REJECTED_MESSAGE };
      }
      const payload = {
        kind: parsed.content.kind,
        subject: parsed.content.subject,
        body: parsed.content.body,
      };
      envelope = await composeServerEnvelope({
        protection: effectiveProtection,
        payload,
        ...(groupId === undefined ? {} : { groupId }),
        rootMessageId: root.id,
      });
      moderationText = moderationTextForPayload(payload);
    }
    const notificationPath = groupId ? conversationNotificationPath(groupId) : undefined;
    const prepared = await reservePreparedMessage({
      authSub: session.user.sub,
      route: "message.thread.create",
      idempotencyKey: parsed.content.idempotencyKey,
      contentProtection: effectiveProtection,
      contentEnvelope: envelope,
      ...(notificationPath === undefined ? {} : { notificationPath }),
      hash: {
        ...(groupId === undefined ? {} : { groupId }),
        rootMessageId: root.id,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      },
    });
    if (!prepared.ok) {
      return {
        success: false,
        error: prepared.message,
        ...(prepared.code === "idempotency_conflict" ? { regenerateKey: true } : {}),
      };
    }
    const budget = groupSendBudget(limits);
    const displayName = senderNameForUser(session.user);
    const result = await createThread(session.token, budget.maxRecipients, {
      ...prepared.envelopeInput,
      ...(moderationText === undefined ? {} : { moderationText }),
      ...(notificationPath === undefined ? {} : { notificationPath }),
      ...(displayName === undefined ? {} : { senderDisplayName: displayName }),
      rootMessageId: root.id,
      ...(label === undefined ? {} : { label }),
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    });
    const threadId = result.thread?.id;
    if (!threadId) return { success: false, error: "The thread could not be created." };
    revalidatePath(`/messages/threads/${threadId}`);
    if (groupId) revalidatePath(`/messages/${groupId}`);
    revalidatePath("/messages");
    revalidatePath("/messages/inbox");
    revalidatePath("/messages/outbox");
    redirect(`/messages/threads/${encodeURIComponent(threadId)}`);
  } catch (error) {
    if (isRedirectError(error)) throw error;
    if (error instanceof MessageServiceError && error.code === "thread_exists") {
      if (surface === "conversation") {
        try {
          const item = await findGroupRootItem(session.token, "member", reference, rootMessageId);
          if (item?.thread?.id) return threadExistsState(item.thread.id);
        } catch {
          // fall through to generic thread exists state
        }
      }
      return threadExistsState();
    }
    return fail("thread create", error, "send");
  }
}

export async function sendThreadReplyAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const threadId = singleFormString(formData, "threadId");
  if (threadId === null || threadId.length === 0) {
    return { success: false, error: "Thread is required." };
  }
  const replyToValue = optionalFormString(formData, "replyToMessageId");
  if (!replyToValue.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  const replyToMessageId =
    replyToValue.value === undefined || replyToValue.value.trim() === ""
      ? undefined
      : replyToValue.value.trim();
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  try {
    const limits = await loadLimits();
    const thread = (await getThread(session.token, "member", threadId)).thread;
    const groupId: string | undefined = thread.groupId;
    let effectiveProtection = thread.contentProtection;
    if (groupId) {
      const group = (await getGroup(session.token, "member", groupId)).group;
      if (group.deletedAt !== undefined) {
        return { success: false, error: "This conversation has been deleted." };
      }
      if (
        group.role === null ||
        !canPostInGroup({
          role: session.user.role,
          membershipRole: group.role,
          postPolicy: group.postPolicy,
          isActiveMember: true,
        })
      ) {
        return { success: false, error: "You cannot post in this conversation." };
      }
      effectiveProtection = group.contentProtection;
    }
    if (!effectiveProtection) {
      return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
    }
    if (parsed.content.contentProtection !== effectiveProtection) {
      return { success: false, error: CONTENT_PROTECTION_MISMATCH_MESSAGE };
    }
    if (effectiveProtection === "e2ee" && !groupId) {
      return { success: false, error: CONTENT_PROTECTION_UNSUPPORTED_MESSAGE };
    }
    let envelope: string;
    let moderationText: string | undefined;
    if (effectiveProtection === "e2ee") {
      const rawEnvelope = singleFormString(formData, "contentEnvelope");
      if (rawEnvelope === null || rawEnvelope === "") {
        return { success: false, error: "Encrypted thread reply needs an encrypted envelope." };
      }
      try {
        envelope = assertEnvelopeForProtection(rawEnvelope, "e2ee");
      } catch {
        return { success: false, error: "The encrypted message envelope is invalid." };
      }
      const roster = await listAllGroupMembers(session.token, "member", groupId!);
      if (!getCryptoGroupWrapCoverage(groupId!, roster).complete) {
        return { success: false, error: E2EE_WRAPS_INCOMPLETE_MESSAGE };
      }
    } else {
      if (formData.get("contentEnvelope") !== null) {
        return { success: false, error: REQUEST_REJECTED_MESSAGE };
      }
      const payload = {
        kind: parsed.content.kind,
        subject: parsed.content.subject,
        body: parsed.content.body,
      };
      envelope = await composeServerEnvelope({
        protection: effectiveProtection,
        payload,
        ...(groupId === undefined ? {} : { groupId }),
        rootMessageId: thread.rootMessageId,
      });
      moderationText = moderationTextForPayload(payload);
    }
    const notificationPath = threadNotificationPath(thread.id);
    const prepared = await reservePreparedMessage({
      authSub: session.user.sub,
      route: "message.thread.reply",
      idempotencyKey: parsed.content.idempotencyKey,
      contentProtection: effectiveProtection,
      contentEnvelope: envelope,
      notificationPath,
      hash: {
        ...(groupId === undefined ? {} : { groupId }),
        rootMessageId: thread.rootMessageId,
        threadId: thread.id,
        ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
      },
    });
    if (!prepared.ok) {
      return {
        success: false,
        error: prepared.message,
        ...(prepared.code === "idempotency_conflict" ? { regenerateKey: true } : {}),
      };
    }
    const budget = groupSendBudget(limits);
    const displayName = senderNameForUser(session.user);
    await sendThreadReply(session.token, budget.maxRecipients, thread.id, {
      ...prepared.envelopeInput,
      ...(moderationText === undefined ? {} : { moderationText }),
      notificationPath,
      ...(displayName === undefined ? {} : { senderDisplayName: displayName }),
      ...(replyToMessageId === undefined ? {} : { replyToMessageId }),
    });
    revalidatePath(`/messages/threads/${thread.id}`);
    if (groupId) {
      revalidatePath(`/messages/${groupId}`);
      revalidatePath(`/messages/threads/${thread.id}`);
    }
    revalidatePath("/messages");
    revalidatePath("/messages/inbox");
    revalidatePath("/messages/outbox");
    return { success: true, message: "Reply sent." };
  } catch (error) {
    if (
      error instanceof MessageServiceError &&
      (error.status === 404 || error.code === "not_found")
    ) {
      return { success: false, error: THREAD_UNAVAILABLE_MESSAGE };
    }
    return fail("thread reply", error, "send");
  }
}
