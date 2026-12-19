import { createHash, randomUUID } from "node:crypto";
import type { AppRole } from "./db";
import {
  MESSAGE_MAX_GROUP_MEMBERS,
  MESSAGE_MAX_RECIPIENTS,
  MESSAGE_PURPOSE_GROUP_MANAGE,
  MESSAGE_PURPOSE_READ,
  MESSAGE_PURPOSE_SEND,
} from "./message-contract";
import {
  MESSAGE_GROUP_NON_ADMIN_CAP_MAX,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  isMessageLabelToken,
  type MessageLabelCatalog,
} from "./message-labels";
import { getMessageSettings, type MessageSettingDefinition } from "./message-client";

export const MESSAGE_GROUP_BATCH_MAX = 10_000;
export const MESSAGE_BROADCAST_LABEL_PREFIX = "bc-";
export const MESSAGE_BROADCAST_LABEL_PATTERN = /^bc-[0-9a-f]{32}$/;

const RUNTIME_KEYS = [
  "max_group_members",
  "max_group_recipients",
  "max_group_batch_recipients",
  "max_sync_recipients",
] as const;

export interface MessageRuntimeLimits {
  maxGroupMembers: number;
  maxGroupRecipients: number;
  maxGroupBatchRecipients: number;
  maxSyncRecipients: number;
}

export class MessageRuntimeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessageRuntimeLimitError";
  }
}

function clampInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

/**
 * Read the current service limits that bound group management and sends. Fail
 * closed when the service settings are unreachable or missing a required key.
 */
export async function getMessageRuntimeLimits(): Promise<MessageRuntimeLimits> {
  const response = await getMessageSettings();
  const definitions = new Map<string, MessageSettingDefinition>(
    response.definitions.map((definition) => [definition.key, definition]),
  );
  const values: Record<(typeof RUNTIME_KEYS)[number], number> = {
    max_group_members: 0,
    max_group_recipients: 0,
    max_group_batch_recipients: 0,
    max_sync_recipients: 0,
  };
  for (const key of RUNTIME_KEYS) {
    const definition = definitions.get(key);
    const raw = response.settings[key];
    const value = clampInt(raw, 1, 1_000_000);
    if (!definition || value === null) {
      throw new MessageRuntimeLimitError(`message setting ${key} is unavailable or invalid`);
    }
    if (value > definition.max || value < definition.min) {
      throw new MessageRuntimeLimitError(`message setting ${key} is out of range`);
    }
    values[key] = value;
  }
  return {
    maxGroupMembers: Math.min(values.max_group_members, MESSAGE_MAX_GROUP_MEMBERS),
    maxGroupRecipients: Math.min(values.max_group_recipients, MESSAGE_MAX_RECIPIENTS),
    maxGroupBatchRecipients: Math.min(values.max_group_batch_recipients, MESSAGE_GROUP_BATCH_MAX),
    maxSyncRecipients: Math.min(values.max_sync_recipients, MESSAGE_GROUP_BATCH_MAX),
  };
}

export interface GroupManageGrantSpec {
  scope: "owned" | "all";
  maxMembers: number;
}

/** Effective group member cap for this role: runtime cap for admins, configured cap for users. */
export function groupMemberLimitCap(role: AppRole, limits: MessageRuntimeLimits): number {
  const runtime = Math.min(Math.max(limits.maxGroupMembers, 1), MESSAGE_MAX_GROUP_MEMBERS);
  if (role === "admin") return runtime;
  const configured = Math.min(
    Math.max(getMessageGroupNonAdminCap(), 1),
    MESSAGE_GROUP_NON_ADMIN_CAP_MAX,
  );
  return Math.min(runtime, configured);
}

/** Non-admin claims use the configured cap; admins use the runtime member cap. */
export function groupManageGrantSpec(
  role: AppRole,
  limits: MessageRuntimeLimits,
): GroupManageGrantSpec {
  if (role === "admin") {
    return { scope: "all", maxMembers: limits.maxGroupMembers };
  }
  const cap = Math.min(
    Math.max(getMessageGroupNonAdminCap(), 1),
    MESSAGE_MAX_GROUP_MEMBERS,
  );
  return { scope: "owned", maxMembers: cap };
}

export interface GroupSendBudget {
  maxRecipients: number;
}

export function groupSendBudget(limits: MessageRuntimeLimits): GroupSendBudget {
  return { maxRecipients: Math.min(Math.max(limits.maxGroupRecipients, 1), MESSAGE_MAX_RECIPIENTS) };
}

export function deriveBroadcastLabel(broadcastId: string): string {
  const digest = createHash("sha256")
    .update(`broadcast:v1:${broadcastId}`, "utf8")
    .digest("hex");
  return `${MESSAGE_BROADCAST_LABEL_PREFIX}${digest.slice(0, 32)}`;
}

export function isBroadcastLabel(label: string): boolean {
  return MESSAGE_BROADCAST_LABEL_PATTERN.test(label);
}

export function newBroadcastId(): string {
  return randomUUID();
}

export function isBroadcastId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export interface GroupLabelResolution {
  label: string;
  displayName: string;
  isBroadcast: boolean;
  config: ReturnType<typeof getMessageLabelCatalog>["groups"][number] | null;
}

/** Resolve a group/thread label for display; unknown/system labels get a safe fallback. */
export function resolveGroupLabelView(
  label: string,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): GroupLabelResolution {
  if (label.startsWith(MESSAGE_BROADCAST_LABEL_PREFIX)) {
    return { label, displayName: "Admin broadcast", isBroadcast: true, config: null };
  }
  const config = catalog.groups.find((item) => item.label === label) ?? null;
  return {
    label,
    displayName: config?.displayName ?? label,
    isBroadcast: false,
    config,
  };
}

export function resolveThreadLabelView(
  label: string | undefined | null,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): { label: string; displayName: string } | null {
  if (!label) return null;
  if (label.startsWith(MESSAGE_BROADCAST_LABEL_PREFIX) || !isMessageLabelToken(label)) {
    return { label, displayName: "Uncategorized thread" };
  }
  const config = catalog.threads.find((item) => item.label === label);
  return { label, displayName: config?.displayName ?? label };
}

export interface GroupConfigValidationInput {
  role: AppRole;
  label: string;
  kind: string;
  postPolicy: string;
  memberVisibility: string;
  memberLimit: number;
  limits: MessageRuntimeLimits;
  catalog?: MessageLabelCatalog;
}

export type GroupConfigValidation =
  | {
      ok: true;
      config: NonNullable<GroupLabelResolution["config"]>;
    }
  | { ok: false; error: string };

/** Validate create/patch inputs against the catalog, role create policy, and limits. */
export function validateGroupCreateInput(input: GroupConfigValidationInput): GroupConfigValidation {
  const catalog = input.catalog ?? getMessageLabelCatalog();
  const config = catalog.groups.find((item) => item.label === input.label);
  if (!config) {
    return { ok: false, error: "Choose a configured group label." };
  }
  if (input.role !== "admin" && config.createPolicy !== "users") {
    return { ok: false, error: "That group label can only be created by an admin." };
  }
  if (input.kind !== config.kind) {
    return { ok: false, error: "Group kind does not match the label configuration." };
  }
  if (input.postPolicy !== config.postPolicy) {
    return { ok: false, error: "Posting policy does not match the label configuration." };
  }
  if (input.memberVisibility !== config.memberVisibility) {
    return { ok: false, error: "Member visibility does not match the label configuration." };
  }
  if (
    !Number.isInteger(input.memberLimit) ||
    input.memberLimit < 1 ||
    input.memberLimit > MESSAGE_MAX_GROUP_MEMBERS
  ) {
    return { ok: false, error: "Member limit must be an integer between 1 and 1,000,000." };
  }
  const cap = groupMemberLimitCap(input.role, input.limits);
  if (input.memberLimit > cap) {
    return { ok: false, error: `Member limit cannot exceed ${cap} for this account.` };
  }
  return { ok: true, config };
}

export function validateGroupCreatePolicy(
  role: AppRole,
  label: string,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): boolean {
  const config = catalog.groups.find((item) => item.label === label);
  if (!config) return false;
  return role === "admin" || config.createPolicy === "users";
}

export function canCreateAnyGroupLabel(
  role: AppRole,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): boolean {
  return catalog.groups.some((config) => role === "admin" || config.createPolicy === "users");
}

/** Whether the member directory should be requested/rendered for this group view. */
export function canViewGroupMembers(input: {
  role: AppRole;
  membershipRole: "owner" | "member" | null;
  memberVisibility: "members" | "owners";
}): boolean {
  if (input.role === "admin") return true;
  if (input.membershipRole === "owner") return true;
  return input.membershipRole === "member" && input.memberVisibility === "members";
}

export function canManageGroup(input: {
  role: AppRole;
  membershipRole: "owner" | "member" | null;
  memberVisibility: "members" | "owners";
  postPolicy: "members" | "owners";
}): boolean {
  if (input.role === "admin") return true;
  return input.membershipRole === "owner";
}

export function canPostInGroup(input: {
  role: AppRole;
  membershipRole: "owner" | "member" | null;
  postPolicy: "members" | "owners";
  isActiveMember?: boolean;
}): boolean {
  const active = input.isActiveMember ?? input.membershipRole !== null;
  if (!active) return false;
  if (input.postPolicy === "members") return true;
  return input.membershipRole === "owner";
}

/** Keep only group targets that may receive admin-only or all-active broadcasts. */
export function isBroadcastGroupMetadata(group: {
  kind: string;
  postPolicy: string;
  memberVisibility: string;
}): boolean {
  return group.kind === "list" && group.postPolicy === "owners" && group.memberVisibility === "owners";
}

export const MESSAGE_GROUP_PURPOSES = {
  read: MESSAGE_PURPOSE_READ,
  send: MESSAGE_PURPOSE_SEND,
  manage: MESSAGE_PURPOSE_GROUP_MANAGE,
} as const;
