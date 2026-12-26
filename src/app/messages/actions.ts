"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  acknowledgeModerationWarning,
  batchGroupMembers,
  createGroup,
  deleteGroup,
  getGroup,
  patchGroup,
  sendGroupMessage,
  updateGroupMemberRole,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  canPostInGroup,
  getMessageRuntimeLimits,
  groupManageGrantSpec,
  groupMemberLimitCap,
  groupSendBudget,
  validateGroupCreateInput,
} from "@/lib/message-groups";
import {
  MessageLabelCatalogError,
  findGroupLabelConfig,
  getMessageLabelCatalog,
} from "@/lib/message-labels";
import { moderationTextForPayload } from "@/lib/message-moderation";
import {
  getE2eeRecipientReadiness,
  resolveMessageRecipientUsernames,
} from "@/lib/message-recipients";
import {
  MessageCryptoStoreError,
  createCryptoGroupWrapRepair,
  getCryptoGroupWrapCoverage,
  getCryptoReadiness,
  listCryptoGroupWrapRecipientSubjects,
  writeInitialCryptoGroupWraps,
} from "@/lib/message-crypto-store";
import {
  MessageProtocolError,
  validateWrapFields,
} from "@/lib/message-crypto-protocol";
import {
  assertEnvelopeForProtection,
  composeServerEnvelope,
  conversationNotificationPath,
  listAllGroupMembers,
  reservePreparedMessage,
  senderNameForUser,
} from "@/lib/message-server";
import { resolveDirectGroupDisplayName, validateGroupDisplayName } from "@/lib/message-sender";
import {
  CONTENT_PROTECTION_MISMATCH_MESSAGE,
  CONTENT_PROTECTION_UNSUPPORTED_MESSAGE,
  GROUP_MEMBERS_IMMUTABLE_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  WARNING_NOT_ACTIVE_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  isVisibleIdempotencyKey,
  parseConversationContentForm,
  parseUsernameList,
  singleFormString,
} from "@/app/messages/conversation-form";
import type { MessageFormActionState } from "@/app/messages/action-state";

const E2EE_SETUP_REQUIRED_MESSAGE =
  "Set up end-to-end encryption in Message settings before using encrypted conversations.";
const E2EE_RECIPIENT_NOT_READY_MESSAGE =
  "One or more conversation participants have not set up end-to-end encryption yet. No messages were sent.";
const E2EE_WRAPS_INCOMPLETE_MESSAGE =
  "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.";
const E2EE_LOCKED_ERROR =
  "No encryption key is available for this account on this device. Restore your encryption identity in Message settings.";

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
  const regenerateKey =
    failure.regenerateKey === true ||
    (error instanceof MessageServiceError &&
      (error.code === "idempotency_conflict" || error.code === "idempotency_expired"));
  return {
    success: false,
    error: failure.error,
    ...(regenerateKey ? { regenerateKey: true } : {}),
  };
}

async function resolveUsernames(
  raw: string,
  options: { allowSelf?: boolean; viewerSub: string; maxCount?: number; allowEmpty?: boolean },
): Promise<{ ok: true; subs: string[] } | { ok: false; error: string }> {
  const usernames = parseUsernameList(raw);
  if (usernames.length === 0) {
    if (options.allowEmpty) return { ok: true, subs: [] };
    return { ok: false, error: "Enter at least one username." };
  }
  if (options.maxCount !== undefined && usernames.length > options.maxCount) {
    return { ok: false, error: "Too many usernames for one batch." };
  }
  const result = await resolveMessageRecipientUsernames(usernames, {
    ...(options.allowSelf ? { allowSelfSub: options.viewerSub } : {}),
  });
  if (result.rejected.length > 0) {
    return { ok: false, error: "Some usernames are not available." };
  }
  return { ok: true, subs: result.resolved.map((item) => item.authSub) };
}

function parseOptionalClientKey(formData: FormData): { ok: true; clientKey?: string } | { ok: false } {
  const values = formData.getAll("clientKey");
  if (values.length === 0) return { ok: true };
  if (values.length !== 1 || typeof values[0] !== "string") return { ok: false };
  if (!isVisibleIdempotencyKey(values[0])) return { ok: false };
  return { ok: true, clientKey: values[0] };
}

export async function createConversationAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const label = singleFormString(formData, "label");
  const displayName = singleFormString(formData, "displayName");
  const contentProtection = singleFormString(formData, "contentProtection");
  const rawLimit = singleFormString(formData, "memberLimit");
  if (label === null || displayName === null || contentProtection === null) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const catalog = getMessageLabelCatalog();
  const config = findGroupLabelConfig(catalog, label);
  if (!config) return { success: false, error: "Choose a configured conversation label." };
  const clientKey = parseOptionalClientKey(formData);
  if (!clientKey.ok) return { success: false, error: REQUEST_REJECTED_MESSAGE };
  let createdGroupId: string;
  let isE2ee = false;
  try {
    const limits = await loadLimits();
    const memberLimit =
      rawLimit === null || rawLimit.trim() === ""
        ? config.memberLimit ?? groupMemberLimitCap(session.user.role, limits)
        : Number(rawLimit.trim());
    const initialRaw = singleFormString(formData, "initialMembers") ?? "";
    const members = await resolveUsernames(initialRaw, {
      viewerSub: session.user.sub,
      maxCount: limits.maxGroupBatchRecipients,
      allowEmpty: true,
    });
    if (!members.ok) return { success: false, error: members.error };
    const validated = validateGroupCreateInput({
      role: session.user.role,
      label,
      displayName,
      contentProtection,
      kind: config.kind,
      postPolicy: config.postPolicy,
      memberVisibility: config.memberVisibility,
      memberLimit,
      initialMembers: members.subs,
      viewerSub: session.user.sub,
      limits,
      catalog,
    });
    if (!validated.ok) return { success: false, error: validated.error };
    if (validated.config.contentProtection === "e2ee") {
      isE2ee = true;
      const readiness = getE2eeRecipientReadiness([
        session.user.sub,
        ...validated.config.initialMembers,
      ]);
      if (readiness.ready === false) {
        const viewerReady = getCryptoReadiness(session.user.sub).ready;
        return {
          success: false,
          error:
            viewerReady && readiness.missingAuthSubs.length > 0
              ? E2EE_RECIPIENT_NOT_READY_MESSAGE
              : E2EE_SETUP_REQUIRED_MESSAGE,
        };
      }
    }
    const grant = groupManageGrantSpec(session.user.role, limits);
    const result = await createGroup(session.token, grant, {
      label: validated.config.label,
      kind: validated.config.kind,
      displayName: validated.config.displayName,
      contentProtection: validated.config.contentProtection,
      postPolicy: validated.config.postPolicy,
      memberVisibility: validated.config.memberVisibility,
      memberLimit: validated.config.memberLimit,
      initialMembers: validated.config.initialMembers,
      ...(clientKey.clientKey === undefined ? {} : { clientKey: clientKey.clientKey }),
    });
    createdGroupId = result.group.id;
  } catch (error) {
    if (error instanceof MessageLabelCatalogError) return { success: false, error: error.message };
    return fail("conversation create", error);
  }
  revalidatePath("/messages");
  revalidatePath("/admin/messages/groups");
  redirect(
    `/messages/${encodeURIComponent(createdGroupId)}${isE2ee ? "?setup=1" : ""}`,
  );
}

export async function sendConversationMessageAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Conversation is required." };
  }
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  try {
    const limits = await loadLimits();
    const group = (await getGroup(session.token, "member", groupId)).group;
    if (group.deletedAt !== undefined) {
      return { success: false, error: "This conversation has been deleted." };
    }
    if (group.role === null) {
      return { success: false, error: "Only conversation members can send messages." };
    }
    if (
      !canPostInGroup({
        role: session.user.role,
        membershipRole: group.role,
        postPolicy: group.postPolicy,
        isActiveMember: true,
      })
    ) {
      return { success: false, error: "Only conversation owners can post in this conversation." };
    }
    if (parsed.content.contentProtection !== group.contentProtection) {
      return { success: false, error: CONTENT_PROTECTION_MISMATCH_MESSAGE };
    }
    const protection = group.contentProtection;
    let envelope: string;
    let moderationText: string | undefined;
    if (protection === "e2ee") {
      const rawEnvelope = singleFormString(formData, "contentEnvelope");
      if (rawEnvelope === null || rawEnvelope === "") {
        return { success: false, error: E2EE_LOCKED_ERROR };
      }
      try {
        envelope = assertEnvelopeForProtection(rawEnvelope, "e2ee");
      } catch {
        return { success: false, error: "The encrypted message envelope is invalid." };
      }
      const roster = await listAllGroupMembers(session.token, "member", groupId);
      const coverage = getCryptoGroupWrapCoverage(groupId, roster);
      if (!coverage.complete) {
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
        protection,
        payload,
        groupId,
      });
      moderationText = moderationTextForPayload(payload);
    }
    const notificationPath = conversationNotificationPath(groupId);
    const prepared = await reservePreparedMessage({
      authSub: session.user.sub,
      route: "message.group.send",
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
    const budget = groupSendBudget(limits);
    const displayName = senderNameForUser(session.user);
    await sendGroupMessage(session.token, budget.maxRecipients, groupId, {
      ...prepared.envelopeInput,
      ...(moderationText === undefined ? {} : { moderationText }),
      notificationPath,
      ...(displayName === undefined ? {} : { senderDisplayName: displayName }),
    });
    revalidatePath(`/messages/${groupId}`);
    revalidatePath("/messages");
    revalidatePath("/messages/outbox");
    return { success: true, message: "Message sent." };
  } catch (error) {
    return fail("send message", error, "send");
  }
}

export async function updateConversationSettingsAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const rawDisplayName = singleFormString(formData, "displayName");
  const postPolicy = singleFormString(formData, "postPolicy");
  const rawLimit = singleFormString(formData, "memberLimit");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Conversation is required." };
  }
  try {
    const limits = await loadLimits();
    const current = (await getGroup(session.token, "member", groupId)).group;
    if (current.role !== "owner") {
      return { success: false, error: "Only conversation owners can change settings." };
    }
    const patch: { displayName?: string; postPolicy?: string; memberLimit?: number } = {};
    if (rawDisplayName !== null) {
      if (current.kind === "direct") {
        const resolved = resolveDirectGroupDisplayName(rawDisplayName, {
          totalParticipants: current.memberCount ?? 2,
          ownerDisplayName: senderNameForUser(session.user) ?? null,
        });
        if (!resolved.ok) return { success: false, error: resolved.error };
        patch.displayName = resolved.value;
      } else {
        const validated = validateGroupDisplayName(rawDisplayName);
        if (!validated.ok) {
          return {
            success: false,
            error:
              rawDisplayName.trim() === ""
                ? "Conversation name is required."
                : validated.error,
          };
        }
        patch.displayName = validated.value;
      }
    }
    if (postPolicy !== null && postPolicy !== "") {
      if (postPolicy !== "members" && postPolicy !== "owners") {
        return { success: false, error: "Posting policy must be members or owners." };
      }
      const catalog = getMessageLabelCatalog();
      const config = findGroupLabelConfig(catalog, current.label);
      if (config && postPolicy !== config.postPolicy) {
        return { success: false, error: "Posting policy must match the configured label." };
      }
      patch.postPolicy = postPolicy;
    }
    if (rawLimit !== null && rawLimit.trim() !== "") {
      if (!/^\d+$/.test(rawLimit.trim())) {
        return { success: false, error: "Member limit must be an integer." };
      }
      const value = Number(rawLimit.trim());
      const cap = groupMemberLimitCap(session.user.role, limits);
      if (!Number.isSafeInteger(value) || value < 1 || value > 1_000_000 || value > cap) {
        return { success: false, error: `Member limit must be between 1 and ${cap}.` };
      }
      patch.memberLimit = value;
    }
    if (Object.keys(patch).length === 0) {
      return { success: false, error: "No changes were provided." };
    }
    const grant = groupManageGrantSpec(session.user.role, limits);
    await patchGroup(session.token, grant, groupId, patch);
    revalidatePath(`/messages/${groupId}`);
    revalidatePath("/messages");
    return { success: true, message: "Conversation settings updated." };
  } catch (error) {
    return fail("conversation update", error);
  }
}

export async function deleteConversationAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Conversation is required." };
  }
  try {
    const limits = await loadLimits();
    const grant = groupManageGrantSpec(session.user.role, limits);
    await deleteGroup(session.token, grant, groupId);
  } catch (error) {
    return fail("conversation delete", error);
  }
  revalidatePath("/messages");
  revalidatePath("/admin/messages/groups");
  redirect("/messages");
}

export async function addConversationMembersAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const raw = singleFormString(formData, "usernames");
  if (groupId === null || raw === null) {
    return { success: false, error: "Conversation and usernames are required." };
  }
  try {
    const limits = await loadLimits();
    const group = (await getGroup(session.token, "member", groupId)).group;
    if (group.contentProtection === "e2ee") {
      return { success: false, error: GROUP_MEMBERS_IMMUTABLE_MESSAGE };
    }
    const resolved = await resolveUsernames(raw, {
      viewerSub: session.user.sub,
      maxCount: limits.maxGroupBatchRecipients,
    });
    if (!resolved.ok) return { success: false, error: resolved.error };
    const grant = groupManageGrantSpec(session.user.role, limits);
    const result = await batchGroupMembers(session.token, grant, groupId, {
      add: resolved.subs,
    });
    revalidatePath(`/messages/${groupId}`);
    return {
      success: true,
      message: `Added ${result.added}; unchanged ${result.unchanged}. Member count ${result.memberCount}.`,
    };
  } catch (error) {
    return fail("conversation members add", error);
  }
}

export async function removeConversationMembersAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const usernames = parseUsernameList(singleFormString(formData, "usernames") ?? "");
  if (groupId === null || usernames.length === 0) {
    return { success: false, error: "Conversation and usernames are required." };
  }
  try {
    const limits = await loadLimits();
    const group = (await getGroup(session.token, "member", groupId)).group;
    if (group.contentProtection === "e2ee") {
      return { success: false, error: GROUP_MEMBERS_IMMUTABLE_MESSAGE };
    }
    const result = await resolveMessageRecipientUsernames(usernames, {
      allowSelfSub: session.user.sub,
      requireEligible: false,
    });
    const rejected = result.rejected;
    const invalidSelf = result.resolved.filter((item) => item.authSub === session.user.sub);
    if (rejected.length > 0 || invalidSelf.length > 0) {
      return { success: false, error: "Some usernames are not available." };
    }
    const grant = groupManageGrantSpec(session.user.role, limits);
    const batch = await batchGroupMembers(session.token, grant, groupId, {
      remove: result.resolved.map((item) => item.authSub),
    });
    revalidatePath(`/messages/${groupId}`);
    return {
      success: true,
      message: `Removed ${batch.removed}; unchanged ${batch.unchanged}. Member count ${batch.memberCount}.`,
    };
  } catch (error) {
    return fail("conversation members remove", error);
  }
}

export async function setConversationMemberRoleAction(
  _prevState: MessageFormActionState | null,
  formData: FormData,
): Promise<MessageFormActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const username = singleFormString(formData, "username");
  const role = singleFormString(formData, "role");
  if (groupId === null || username === null || (role !== "owner" && role !== "member")) {
    return { success: false, error: "Conversation, username, and role are required." };
  }
  try {
    const limits = await loadLimits();
    const result = await resolveMessageRecipientUsernames([username], {
      allowSelfSub: session.user.sub,
      requireEligible: false,
    });
    if (result.rejected.length > 0 || result.resolved.length !== 1) {
      return { success: false, error: "That username is not available." };
    }
    const grant = groupManageGrantSpec(session.user.role, limits);
    await updateGroupMemberRole(
      session.token,
      grant,
      groupId,
      result.resolved[0]!.authSub,
      role,
    );
    revalidatePath(`/messages/${groupId}`);
    return { success: true, message: "Member role updated." };
  } catch (error) {
    return fail("conversation member role", error);
  }
}

export interface WrapSetupMember {
  participantSubject: string;
  publicIdentityJson: string;
  fingerprint: string;
  hasWrap: boolean;
}

export type WrapSetupContextResult =
  | {
      ok: true;
      groupId: string;
      groupCreatedAt: number;
      members: WrapSetupMember[];
      missingSubjects: string[];
      existingWrapCount: number;
    }
  | { ok: false; error: string };

export async function loadGroupWrapSetupContextAction(
  groupId: string,
): Promise<WrapSetupContextResult> {
  const session = await requireSession();
  if (!session.ok) return { ok: false, error: session.state.error ?? SESSION_EXPIRED_MESSAGE };
  if (typeof groupId !== "string" || groupId.length === 0 || groupId.length > 128) {
    return { ok: false, error: "Conversation is required." };
  }
  try {
    const group = (await getGroup(session.token, "member", groupId)).group;
    if (group.contentProtection !== "e2ee") {
      return { ok: false, error: "This conversation is not end-to-end encrypted." };
    }
    if (group.role === null) {
      return { ok: false, error: "Active membership is required." };
    }
    const roster = await listAllGroupMembers(session.token, "member", groupId);
    const existingRecipients = new Set(listCryptoGroupWrapRecipientSubjects(groupId));
    const readiness = getE2eeRecipientReadiness(roster);
    if (!readiness.ready) {
      return { ok: false, error: E2EE_RECIPIENT_NOT_READY_MESSAGE };
    }
    const members: WrapSetupMember[] = readiness.readyRecipients.map((recipient) => ({
      participantSubject: recipient.authSub,
      publicIdentityJson: recipient.publicIdentityJson,
      fingerprint: recipient.identityFingerprint,
      hasWrap: existingRecipients.has(recipient.authSub),
    }));
    return {
      ok: true,
      groupId,
      groupCreatedAt: group.createdAt,
      members,
      missingSubjects: members.filter((m) => !m.hasWrap).map((m) => m.participantSubject),
      existingWrapCount: existingRecipients.size,
    };
  } catch (error) {
    if (error instanceof MessageServiceError) {
      return { ok: false, error: "Encryption setup could not be loaded right now." };
    }
    return { ok: false, error: "Encryption setup could not be loaded right now." };
  }
}

export async function submitInitialGroupWrapsAction(input: {
  groupId: string;
  wraps: unknown[];
}): Promise<{ ok: boolean; error?: string; inserted?: number; unchanged?: number }> {
  const session = await requireSession();
  if (!session.ok) return { ok: false, error: session.state.error ?? SESSION_EXPIRED_MESSAGE };
  try {
    if (!input || typeof input.groupId !== "string" || !Array.isArray(input.wraps)) {
      return { ok: false, error: REQUEST_REJECTED_MESSAGE };
    }
    const group = (await getGroup(session.token, "member", input.groupId)).group;
    if (group.contentProtection !== "e2ee") {
      return { ok: false, error: CONTENT_PROTECTION_UNSUPPORTED_MESSAGE };
    }
    if (group.role !== "owner") {
      return { ok: false, error: "Only a conversation owner can finish initial encryption setup." };
    }
    const roster = await listAllGroupMembers(session.token, "member", input.groupId);
    const readiness = getE2eeRecipientReadiness(roster);
    if (!readiness.ready) return { ok: false, error: E2EE_RECIPIENT_NOT_READY_MESSAGE };
    const wraps = input.wraps.map((value) => validateWrapFields(value));
    const result = writeInitialCryptoGroupWraps({
      groupId: input.groupId,
      callerAuthSub: session.user.sub,
      groupCreatorAuthSub: session.user.sub,
      activeRoster: roster,
      wraps,
    });
    revalidatePath(`/messages/${input.groupId}`);
    return { ok: true, inserted: result.inserted, unchanged: result.unchanged };
  } catch (error) {
    if (error instanceof MessageProtocolError || error instanceof MessageCryptoStoreError) {
      return { ok: false, error: error.message };
    }
    if (error instanceof MessageServiceError) {
      return { ok: false, error: "Encryption key setup could not be saved right now." };
    }
    return { ok: false, error: "Encryption key setup could not be saved right now." };
  }
}

export async function submitWrapRepairsAction(input: {
  groupId: string;
  wraps: unknown[];
}): Promise<{ ok: boolean; error?: string; created?: number; unchanged?: number }> {
  const session = await requireSession();
  if (!session.ok) return { ok: false, error: session.state.error ?? SESSION_EXPIRED_MESSAGE };
  try {
    if (!input || typeof input.groupId !== "string" || !Array.isArray(input.wraps)) {
      return { ok: false, error: REQUEST_REJECTED_MESSAGE };
    }
    const group = (await getGroup(session.token, "member", input.groupId)).group;
    if (group.contentProtection !== "e2ee") {
      return { ok: false, error: CONTENT_PROTECTION_UNSUPPORTED_MESSAGE };
    }
    if (group.role === null) {
      return { ok: false, error: "Active membership is required." };
    }
    const roster = await listAllGroupMembers(session.token, "member", input.groupId);
    let created = 0;
    let unchanged = 0;
    for (const raw of input.wraps) {
      const wrap = validateWrapFields(raw);
      const result = createCryptoGroupWrapRepair({
        groupId: input.groupId,
        callerAuthSub: session.user.sub,
        recipientAuthSub: wrap.recipientAuthSub,
        wrap,
        activeRoster: roster,
        callerIsActiveMember: group.role !== null,
        groupCreatedAt: group.createdAt,
      });
      if (result.status === "created") created += 1;
      else unchanged += 1;
    }
    revalidatePath(`/messages/${input.groupId}`);
    return { ok: true, created, unchanged };
  } catch (error) {
    if (error instanceof MessageProtocolError || error instanceof MessageCryptoStoreError) {
      return { ok: false, error: error.message };
    }
    if (error instanceof MessageServiceError) {
      return { ok: false, error: "Encryption key repair could not be saved right now." };
    }
    return { ok: false, error: "Encryption key repair could not be saved right now." };
  }
}

export interface ModerationWarningDismissState {
  success: boolean;
  error?: string;
}

export async function dismissModerationWarningAction(
  _prevState: ModerationWarningDismissState | null,
  formData: FormData,
): Promise<ModerationWarningDismissState> {
  const session = await requireSession();
  if (!session.ok) {
    return { success: false, error: session.state.error ?? SESSION_EXPIRED_MESSAGE };
  }
  const warningId = singleFormString(formData, "warningId");
  if (warningId === null || warningId.length === 0 || warningId.length > 128) {
    return { success: false, error: WARNING_NOT_ACTIVE_MESSAGE };
  }
  try {
    await acknowledgeModerationWarning(session.token, warningId);
  } catch (error) {
    const failure = actionFailure("moderation warning acknowledge", error);
    if (error instanceof MessageServiceError && error.code === "not_found") {
      return { success: false, error: WARNING_NOT_ACTIVE_MESSAGE };
    }
    return { success: false, error: failure.error };
  }
  revalidatePath("/messages", "layout");
  return { success: true };
}
