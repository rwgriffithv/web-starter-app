"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  createGroup,
  batchGroupMembers,
  deleteGroup,
  getGroup,
  patchGroup,
  sendGroupMessage,
  updateGroupMemberRole,
  type GroupManageGrant,
  type GroupReadScope,
} from "@/lib/message-client";
import {
  MessageRuntimeLimitError,
  getMessageRuntimeLimits,
  groupManageGrantSpec,
  groupMemberLimitCap,
  groupSendBudget,
  validateGroupCreateInput,
} from "@/lib/message-groups";
import {
  MESSAGE_GROUP_MEMBER_LIMIT_MAX,
  MessageLabelCatalogError,
  findGroupLabelConfig,
  getMessageLabelCatalog,
} from "@/lib/message-labels";
import { resolveMessageRecipientUsernames } from "@/lib/message-recipients";
import {
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "@/app/messages/error-message";
import {
  parseConversationContentForm,
  parseUsernameList,
  singleFormString,
} from "@/app/messages/conversation-form";

export interface GroupActionState {
  success: boolean;
  error?: string;
  message?: string;
  regenerateKey?: boolean;
}

async function requireSession(): Promise<
  | { ok: true; token: string; user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> }
  | { ok: false; state: GroupActionState }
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

function readScopeFor(role: "admin" | "guest"): GroupReadScope {
  return role === "admin" ? "all" : "member";
}

function failureState(operation: string, error: unknown): GroupActionState {
  const failure = actionFailure(operation, error);
  return {
    success: false,
    error: failure.error,
    ...(failure.regenerateKey ? { regenerateKey: true } : {}),
  };
}

export async function createGroupAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const label = singleFormString(formData, "label");
  const rawLimit = singleFormString(formData, "memberLimit");
  if (label === null || rawLimit === null || !/^\d+$/.test(rawLimit.trim())) {
    return { success: false, error: "Choose a label and member limit." };
  }
  const memberLimit = Number(rawLimit.trim());
  if (!Number.isSafeInteger(memberLimit) || memberLimit < 1 || memberLimit > 1_000_000) {
    return { success: false, error: "Member limit must be an integer between 1 and 1,000,000." };
  }
  const catalog = getMessageLabelCatalog();
  const config = findGroupLabelConfig(catalog, label);
  if (!config) return { success: false, error: "Choose a configured group label." };
  let createdGroupId: string;
  try {
    const limits = await loadLimits();
    const validated = validateGroupCreateInput({
      role: session.user.role,
      label: config.label,
      kind: config.kind,
      postPolicy: config.postPolicy,
      memberVisibility: config.memberVisibility,
      memberLimit,
      limits,
      catalog,
    });
    if (!validated.ok) return { success: false, error: validated.error };
    const grant = groupManageGrantSpec(session.user.role, limits);
    const result = await createGroup(session.token, grant, {
      label: validated.config.label,
      kind: validated.config.kind,
      postPolicy: validated.config.postPolicy,
      memberVisibility: validated.config.memberVisibility,
      memberLimit,
    });
    createdGroupId = result.group.id;
  } catch (error) {
    if (error instanceof MessageLabelCatalogError) {
      return { success: false, error: error.message };
    }
    return failureState("group create", error);
  }
  revalidatePath("/messages/groups");
  revalidatePath("/admin/messages/groups");
  redirect(`/messages/groups/${encodeURIComponent(createdGroupId)}`);
}

export async function updateGroupAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const postPolicy = singleFormString(formData, "postPolicy");
  const rawLimit = singleFormString(formData, "memberLimit");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Group is required." };
  }
  const patch: { postPolicy?: string; memberLimit?: number } = {};
  if (postPolicy !== null && postPolicy !== "") {
    if (postPolicy !== "members" && postPolicy !== "owners") {
      return { success: false, error: "Posting policy must be members or owners." };
    }
    patch.postPolicy = postPolicy;
  }
  if (rawLimit !== null && rawLimit.trim() !== "") {
    if (!/^\d+$/.test(rawLimit.trim())) {
      return { success: false, error: "Member limit must be an integer." };
    }
    const value = Number(rawLimit.trim());
    if (!Number.isSafeInteger(value) || value < 1 || value > MESSAGE_GROUP_MEMBER_LIMIT_MAX) {
      return { success: false, error: "Member limit must be between 1 and 1,000,000." };
    }
    patch.memberLimit = value;
  }
  if (patch.postPolicy === undefined && patch.memberLimit === undefined) {
    return { success: false, error: "Provide a policy or member limit to update." };
  }
  try {
    const limits = await loadLimits();
    const current = await getGroup(
      session.token,
      readScopeFor(session.user.role),
      groupId,
    );
    const config = findGroupLabelConfig(getMessageLabelCatalog(), current.group.label);
    if (config && patch.postPolicy !== undefined && patch.postPolicy !== config.postPolicy) {
      return { success: false, error: "Posting policy must match the configured label." };
    }
    if (patch.memberLimit !== undefined) {
      const cap = groupMemberLimitCap(session.user.role, limits);
      if (patch.memberLimit > cap) {
        return { success: false, error: `Member limit cannot exceed ${cap} for this account.` };
      }
    }
    const grant: GroupManageGrant = groupManageGrantSpec(session.user.role, limits);
    await patchGroup(session.token, grant, groupId, patch);
    revalidatePath(`/messages/groups/${groupId}`);
    revalidatePath("/admin/messages/groups");
    return { success: true };
  } catch (error) {
    return failureState("group update", error);
  }
}

export async function deleteGroupAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Group is required." };
  }
  try {
    const limits = await loadLimits();
    const grant = groupManageGrantSpec(session.user.role, limits);
    await deleteGroup(session.token, grant, groupId);
  } catch (error) {
    return failureState("group delete", error);
  }
  revalidatePath("/messages/groups");
  revalidatePath("/admin/messages/groups");
  redirect("/messages/groups");
}

async function resolveUsernames(
  raw: string,
  options: { allowIneligible?: boolean; viewerSub: string; maxCount?: number },
) {
  const usernames = parseUsernameList(raw);
  if (usernames.length === 0) {
    return { ok: false as const, error: "Enter at least one username." };
  }
  if (options.maxCount !== undefined && usernames.length > options.maxCount) {
    return { ok: false as const, error: "Too many usernames for one batch." };
  }
  const result = await resolveMessageRecipientUsernames(usernames, {
    allowSelfSub: options.viewerSub,
    ...(options.allowIneligible ? { requireEligible: false } : {}),
  });
  if (result.rejected.length > 0) {
    return { ok: false as const, error: "Some usernames are not available." };
  }
  return { ok: true as const, subs: result.resolved.map((item) => item.authSub) };
}

export async function addGroupMembersAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const raw = singleFormString(formData, "usernames");
  if (groupId === null || raw === null) {
    return { success: false, error: "Group and usernames are required." };
  }
  try {
    const limits = await loadLimits();
    const resolved = await resolveUsernames(raw, {
      viewerSub: session.user.sub,
      maxCount: limits.maxGroupBatchRecipients,
    });
    if (!resolved.ok) return { success: false, error: resolved.error };
    const grant = groupManageGrantSpec(session.user.role, limits);
    const result = await batchGroupMembers(session.token, grant, groupId, {
      add: resolved.subs,
    });
    revalidatePath(`/messages/groups/${groupId}`);
    revalidatePath("/admin/messages/groups");
    return {
      success: true,
      message: `Added ${result.added}; unchanged ${result.unchanged}. Member count ${result.memberCount}.`,
    };
  } catch (error) {
    return failureState("group members add", error);
  }
}

export async function removeGroupMembersAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const raw = singleFormString(formData, "usernames");
  if (groupId === null || raw === null) {
    return { success: false, error: "Group and usernames are required." };
  }
  try {
    const limits = await loadLimits();
    const resolved = await resolveUsernames(raw, {
      allowIneligible: true,
      viewerSub: session.user.sub,
      maxCount: limits.maxGroupBatchRecipients,
    });
    if (!resolved.ok) return { success: false, error: resolved.error };
    const grant = groupManageGrantSpec(session.user.role, limits);
    const result = await batchGroupMembers(session.token, grant, groupId, {
      remove: resolved.subs,
    });
    revalidatePath(`/messages/groups/${groupId}`);
    revalidatePath("/admin/messages/groups");
    return {
      success: true,
      message: `Removed ${result.removed}; unchanged ${result.unchanged}. Member count ${result.memberCount}.`,
    };
  } catch (error) {
    return failureState("group members remove", error);
  }
}

export async function setGroupMemberRoleAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  const username = singleFormString(formData, "username");
  const role = singleFormString(formData, "role");
  if (groupId === null || username === null || (role !== "owner" && role !== "member")) {
    return { success: false, error: "Group, username, and role are required." };
  }
  try {
    const limits = await loadLimits();
    const resolved = await resolveUsernames(username, {
      allowIneligible: true,
      viewerSub: session.user.sub,
    });
    if (!resolved.ok || resolved.subs.length !== 1) {
      return { success: false, error: "That username is not available." };
    }
    const grant = groupManageGrantSpec(session.user.role, limits);
    await updateGroupMemberRole(session.token, grant, groupId, resolved.subs[0]!, role);
    revalidatePath(`/messages/groups/${groupId}`);
    revalidatePath("/admin/messages/groups");
    return { success: true, message: "Member role updated." };
  } catch (error) {
    return failureState("group member role", error);
  }
}

export async function sendGroupMessageAction(
  _prevState: GroupActionState | null,
  formData: FormData,
): Promise<GroupActionState> {
  const session = await requireSession();
  if (!session.ok) return session.state;
  const groupId = singleFormString(formData, "groupId");
  if (groupId === null || groupId.length === 0) {
    return { success: false, error: "Group is required." };
  }
  const parsed = parseConversationContentForm(formData);
  if (!parsed.ok) return { success: false, error: parsed.error };
  const threadLabelRaw = singleFormString(formData, "threadLabel");
  if (threadLabelRaw === null) {
    return { success: false, error: "Thread choice was invalid." };
  }
  const threadLabel = threadLabelRaw.trim() === "" ? undefined : threadLabelRaw.trim();
  if (threadLabel !== undefined) {
    const catalog = getMessageLabelCatalog();
    if (!catalog.threads.some((thread) => thread.label === threadLabel)) {
      return { success: false, error: "Choose a configured thread label." };
    }
  }
  try {
    const limits = await loadLimits();
    const budget = groupSendBudget(limits);
    await sendGroupMessage(session.token, budget.maxRecipients, groupId, {
      ...parsed.content,
      ...(threadLabel === undefined ? {} : { threadLabel }),
    });
    revalidatePath(`/messages/groups/${groupId}`);
    revalidatePath("/messages/outbox");
    return { success: true, message: "Message sent.", };
  } catch (error) {
    const failure = actionFailure("group message send", error, "send");
    return {
      success: false,
      error: failure.error,
      ...(failure.regenerateKey ? { regenerateKey: true } : {}),
    };
  }
}
