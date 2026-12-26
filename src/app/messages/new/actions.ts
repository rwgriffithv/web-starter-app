"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomUUID } from "node:crypto";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  createDirectGroup,
  sendGroupMessage,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
  groupSendBudget,
  validateDirectGroupCreateInput,
} from "@/lib/message-groups";
import { moderationTextForPayload } from "@/lib/message-moderation";
import {
  getE2eeRecipientReadiness,
  resolveMessageRecipientUsernames,
} from "@/lib/message-recipients";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import {
  composeServerEnvelope,
  conversationNotificationPath,
  reservePreparedMessage,
  senderNameForUser,
} from "@/lib/message-server";
import { messageSendRequestHash } from "@/lib/message-crypto-protocol";
import { messageSourceApp } from "@/lib/message-server";
import {
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  isVisibleIdempotencyKey,
  optionalFormString,
  parseConversationContentForm,
  parseUsernameList,
  singleFormString,
} from "@/app/messages/conversation-form";
import type { MessageFormActionState } from "@/app/messages/action-state";

const E2EE_SETUP_REQUIRED_MESSAGE =
  "Set up end-to-end encryption in Message settings before using encrypted conversations.";
const E2EE_RECIPIENT_NOT_READY_MESSAGE =
  "One or more recipients have not set up end-to-end encryption yet. No messages were sent.";

export async function sendDirectMessageAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) return { success: false, error: SESSION_EXPIRED_MESSAGE };
  const recipientsRaw = singleFormString(formData, "recipients");
  if (recipientsRaw === null) return { success: false, error: "Enter at least one recipient." };
  const usernames = parseUsernameList(recipientsRaw);
  if (usernames.length === 0) return { success: false, error: "Enter at least one recipient." };
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  const displayNameValue = optionalFormString(formData, "displayName");
  if (!displayNameValue.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  const clientKeyValue = optionalFormString(formData, "clientKey");
  if (!clientKeyValue.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  let clientKey: string;
  if (clientKeyValue.value === undefined || clientKeyValue.value === "") {
    clientKey = randomUUID();
  } else if (!isVisibleIdempotencyKey(clientKeyValue.value)) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  } else {
    clientKey = clientKeyValue.value;
  }
  const recipientLookup = await resolveMessageRecipientUsernames(usernames);
  if (recipientLookup.rejected.length > 0 || recipientLookup.resolved.length === 0) {
    return { success: false, error: "Some recipients are not available." };
  }
  const recipientSubs = recipientLookup.resolved.map((item) => item.authSub);
  try {
    const limits = await getMessageRuntimeLimits();
    const validated = validateDirectGroupCreateInput({
      recipients: recipientSubs,
      displayName: displayNameValue.value,
      contentProtection: parsed.content.contentProtection,
      viewerSub: user.sub,
      ownerDisplayName: senderNameForUser(user) ?? null,
      role: user.role,
      limits,
    });
    if (!validated.ok) return { success: false, error: validated.error };
    const protection = validated.config.contentProtection;
    if (protection === "e2ee") {
      const readiness = getE2eeRecipientReadiness([user.sub, ...validated.config.initialMembers]);
      if (!readiness.ready) {
        const viewerReady = getCryptoReadiness(user.sub).ready;
        return {
          success: false,
          error:
            viewerReady && readiness.missingAuthSubs.length > 0
              ? E2EE_RECIPIENT_NOT_READY_MESSAGE
              : E2EE_SETUP_REQUIRED_MESSAGE,
        };
      }
    }
    const budget = groupSendBudget(limits);
    const groupResult = await createDirectGroup(token, budget.maxRecipients, {
      recipients: validated.config.initialMembers,
      displayName: validated.config.displayName,
      contentProtection: protection,
      clientKey,
    });
    const groupId = groupResult.group.id;
    if (protection === "e2ee") {
      // The group key does not exist yet, so the composed message cannot be
      // encrypted here. Hand the destination back to the client, which parks
      // the draft until setup finishes instead of silently dropping it.
      revalidatePath("/messages");
      return {
        success: true,
        groupId,
        redirectTo: `/messages/${encodeURIComponent(groupId)}?setup=1`,
      };
    }
    const payload = {
      kind: parsed.content.kind,
      subject: parsed.content.subject,
      body: parsed.content.body,
    };
    const envelope = await composeServerEnvelope({
      protection: protection as "plaintext" | "managed",
      payload,
      groupId,
    });
    const notificationPath = conversationNotificationPath(groupId);
    const prepared = await reservePreparedMessage({
      authSub: user.sub,
      route: "message.direct.create",
      idempotencyKey: parsed.content.idempotencyKey,
      contentProtection: protection,
      contentEnvelope: envelope,
      notificationPath,
      hash: { groupId },
    });
    if (!prepared.ok) {
      return {
        success: false,
        error: prepared.message,
        ...(prepared.code === "idempotency_conflict" ? { regenerateKey: true } : {}),
      };
    }
    const displayName = senderNameForUser(user);
    await sendGroupMessage(token, budget.maxRecipients, groupId, {
      ...prepared.envelopeInput,
      moderationText: moderationTextForPayload(payload),
      notificationPath,
      ...(displayName === undefined ? {} : { senderDisplayName: displayName }),
    });
    revalidatePath("/messages");
    revalidatePath("/messages/inbox");
    revalidatePath("/messages/outbox");
    redirect(`/messages/${encodeURIComponent(groupId)}`);
  } catch (error) {
    if (
      error instanceof Error &&
      "digest" in error &&
      typeof (error as { digest?: unknown }).digest === "string" &&
      (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")
    ) {
      throw error;
    }
    if (error instanceof MessageRuntimeLimitError) {
      return { success: false, error: "The message service limits are unavailable right now." };
    }
    if (error instanceof MessageServiceError) {
      const failure = actionFailure("send message", error, "send");
      return {
        success: false,
        error: failure.error,
        ...(failure.regenerateKey ? { regenerateKey: true } : {}),
      };
    }
    const failure = actionFailure("send message", error, "send");
    return { success: false, error: failure.error };
  }
}

void messageSendRequestHash;
void messageSourceApp;
