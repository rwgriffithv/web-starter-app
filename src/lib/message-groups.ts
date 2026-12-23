import type { AppRole } from "./db";
import {
  MESSAGE_MAX_GROUP_MEMBERS,
  MESSAGE_MAX_RECIPIENTS,
} from "./message-contract";
import {
  MESSAGE_PROTECTIONS,
  isMessageContentProtection,
  type MessageContentProtection,
} from "./message-crypto-protocol";
import {
  MESSAGE_GROUP_NON_ADMIN_CAP_MAX,
  getMessageGroupNonAdminCap,
  getMessageLabelCatalog,
  isMessageLabelToken,
  isReservedGroupLabel,
  type MessageLabelCatalog,
} from "./message-labels";
import {
  getMessageSettings,
  type GroupReadScope,
  type MessageSettingDefinition,
} from "./message-client";
import {
  defaultDirectGroupDisplayName,
  validateGroupDisplayName,
} from "./message-sender";

export const MESSAGE_GROUP_BATCH_MAX = 10_000;
export const MESSAGE_DIRECT_START_MAX_RECIPIENTS = 100;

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

/** Only owner-scoped management exists; cross-user admin scope was removed. */
export interface GroupManageGrantSpec {
  scope: "owned";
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
    return { scope: "owned", maxMembers: limits.maxGroupMembers };
  }
  const cap = Math.min(
    Math.max(getMessageGroupNonAdminCap(), 1),
    MESSAGE_MAX_GROUP_MEMBERS,
  );
  return { scope: "owned", maxMembers: cap };
}

/** Admin all-group read scope; unified conversations always uses member scope. */
export function groupReadScope(role: AppRole): GroupReadScope {
  return role === "admin" ? "all" : "member";
}

export interface GroupSendBudget {
  maxRecipients: number;
}

export function groupSendBudget(limits: MessageRuntimeLimits): GroupSendBudget {
  return { maxRecipients: Math.min(Math.max(limits.maxGroupRecipients, 1), MESSAGE_MAX_RECIPIENTS) };
}

export interface GroupLabelResolution {
  label: string;
  displayName: string;
  config: ReturnType<typeof getMessageLabelCatalog>["groups"][number] | null;
}

/** Resolve a catalog group label for display; unknown/system labels fall back safely. */
export function resolveGroupLabelView(
  label: string,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): GroupLabelResolution {
  const config = catalog.groups.find((item) => item.label === label) ?? null;
  return {
    label,
    displayName: config?.displayName ?? label,
    config,
  };
}

export function resolveThreadLabelView(
  label: string | undefined | null,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): { label: string; displayName: string } | null {
  if (!label) return null;
  if (!isMessageLabelToken(label)) {
    return { label, displayName: "Uncategorized thread" };
  }
  const config = catalog.threads.find((item) => item.label === label);
  return { label, displayName: config?.displayName ?? label };
}

export type GroupAccessMode = "owner" | "member" | "admin_read_only" | "none";

/**
 * Three-way access model: owner capability is bound to actual membership;
 * admin role grants read-only non-member visibility, never writes or E2EE keys.
 */
export function groupAccessMode(input: {
  role: AppRole;
  membershipRole: "owner" | "member" | null;
}): GroupAccessMode {
  if (input.membershipRole === "owner") return "owner";
  if (input.membershipRole === "member") return "member";
  return input.role === "admin" ? "admin_read_only" : "none";
}

const VISIBLE_REF = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;

export function isVisibleAuthSub(value: unknown): value is string {
  return typeof value === "string" && VISIBLE_REF.test(value);
}

export interface InitialMembersValidation {
  ok: true;
  members: string[];
}

export type InitialMembersResult =
  | InitialMembersValidation
  | { ok: false; error: string };

/** Validate unique non-self initial group members against explicit bounds. */
export function validateInitialMembers(input: {
  members: readonly string[];
  viewerSub: string;
  maxMembers: number;
  maxBatch: number;
  requireNonEmpty?: boolean;
}): InitialMembersResult {
  if (!Array.isArray(input.members)) {
    return { ok: false, error: "Initial members are invalid." };
  }
  const seen = new Set<string>();
  const members: string[] = [];
  for (const member of input.members) {
    if (!isVisibleAuthSub(member)) {
      return { ok: false, error: "Some selected members are not available." };
    }
    if (member === input.viewerSub) {
      return { ok: false, error: "You cannot add yourself as an initial member." };
    }
    if (seen.has(member)) {
      return { ok: false, error: "Duplicate recipients are not allowed." };
    }
    seen.add(member);
    members.push(member);
  }
  if (input.requireNonEmpty === true && members.length === 0) {
    return {
      ok: false,
      error: "Encrypted groups require at least one other initial member.",
    };
  }
  if (members.length > input.maxBatch) {
    return { ok: false, error: "Too many recipients for one group." };
  }
  if (members.length + 1 > input.maxMembers) {
    return { ok: false, error: "The group member limit would be exceeded." };
  }
  return { ok: true, members };
}

export interface GroupCreateValidationInput {
  role: AppRole;
  label: string;
  displayName: string;
  contentProtection: string;
  kind: string;
  postPolicy: string;
  memberVisibility: string;
  memberLimit: number;
  initialMembers: readonly string[];
  viewerSub: string;
  limits: MessageRuntimeLimits;
  catalog?: MessageLabelCatalog;
}

export interface ValidatedGroupCreateInput {
  label: string;
  displayName: string;
  contentProtection: MessageContentProtection;
  kind: "list" | "room";
  postPolicy: "members" | "owners";
  memberVisibility: "members" | "owners";
  memberLimit: number;
  initialMembers: string[];
}

export type GroupConfigValidation =
  | { ok: true; config: ValidatedGroupCreateInput }
  | { ok: false; error: string };

/** Validate general group create inputs against catalog, protection, and limits. */
export function validateGroupCreateInput(input: GroupCreateValidationInput): GroupConfigValidation {
  const catalog = input.catalog ?? getMessageLabelCatalog();
  if (isReservedGroupLabel(input.label)) {
    return { ok: false, error: "Use New conversation for direct conversations." };
  }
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
  if (!isMessageContentProtection(input.contentProtection)) {
    return {
      ok: false,
      error: `Choose an explicit content protection mode (${MESSAGE_PROTECTIONS.join(", ")}).`,
    };
  }
  const displayName = validateGroupDisplayName(input.displayName);
  if (!displayName.ok) return displayName;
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
  const members = validateInitialMembers({
    members: input.initialMembers,
    viewerSub: input.viewerSub,
    maxMembers: Math.min(input.memberLimit, cap),
    maxBatch: input.limits.maxGroupBatchRecipients,
    requireNonEmpty: input.contentProtection === "e2ee",
  });
  if (!members.ok) return members;
  return {
    ok: true,
    config: {
      label: config.label,
      displayName: displayName.value,
      contentProtection: input.contentProtection,
      kind: config.kind,
      postPolicy: config.postPolicy,
      memberVisibility: config.memberVisibility,
      memberLimit: input.memberLimit,
      initialMembers: members.members,
    },
  };
}

export interface DirectGroupCreateValidationInput {
  recipients: readonly string[];
  displayName: string | null | undefined;
  contentProtection: string;
  viewerSub: string;
  ownerDisplayName?: string | null;
  /** Defaults to guest for user-start flows; admins use the runtime cap. */
  role?: AppRole;
  limits: MessageRuntimeLimits;
}

export type DirectGroupConfigValidation =
  | {
      ok: true;
      config: {
        label: "direct";
        kind: "direct";
        displayName: string;
        contentProtection: MessageContentProtection;
        postPolicy: "members";
        memberVisibility: "members";
        memberLimit: number;
        initialMembers: string[];
      };
    }
  | { ok: false; error: string };

/** Validate a fresh direct-start group (1..N non-self recipients, fresh every time). */
export function validateDirectGroupCreateInput(
  input: DirectGroupCreateValidationInput,
): DirectGroupConfigValidation {
  if (!isMessageContentProtection(input.contentProtection)) {
    return {
      ok: false,
      error: `Choose an explicit content protection mode (${MESSAGE_PROTECTIONS.join(", ")}).`,
    };
  }
  if (!Array.isArray(input.recipients) || input.recipients.length < 1) {
    return { ok: false, error: "Enter at least one recipient." };
  }
  if (input.recipients.length > MESSAGE_DIRECT_START_MAX_RECIPIENTS) {
    return {
      ok: false,
      error: `A new conversation can include at most ${MESSAGE_DIRECT_START_MAX_RECIPIENTS} recipients.`,
    };
  }
  const maxMembers = groupMemberLimitCap(input.role ?? "guest", input.limits);
  const members = validateInitialMembers({
    members: input.recipients,
    viewerSub: input.viewerSub,
    maxMembers: Math.min(input.limits.maxGroupMembers, maxMembers),
    maxBatch: Math.min(
      input.limits.maxGroupBatchRecipients,
      input.limits.maxGroupRecipients,
    ),
    requireNonEmpty: true,
  });
  if (!members.ok) return members;
  const totalParticipants = members.members.length + 1;
  const displayName = validateGroupDisplayName(
    input.displayName === undefined ||
      input.displayName === null ||
      input.displayName.trim() === ""
      ? defaultDirectGroupDisplayName(totalParticipants, input.ownerDisplayName)
      : input.displayName,
  );
  if (!displayName.ok) return displayName;
  return {
    ok: true,
    config: {
      label: "direct",
      kind: "direct",
      displayName: displayName.value,
      contentProtection: input.contentProtection,
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: Math.max(totalParticipants, 1),
      initialMembers: members.members,
    },
  };
}

export function validateGroupCreatePolicy(
  role: AppRole,
  label: string,
  catalog: MessageLabelCatalog = getMessageLabelCatalog(),
): boolean {
  if (isReservedGroupLabel(label)) return false;
  const config = catalog.groups.find((item) => item.label === label);
  if (!config) return false;
  return role === "admin" || config.createPolicy === "users";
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

/** Only an actual owner (including an admin who owns the group) can manage it. */
export function canManageGroup(input: {
  role: AppRole;
  membershipRole: "owner" | "member" | null;
  memberVisibility: "members" | "owners";
  postPolicy: "members" | "owners";
}): boolean {
  void input.role;
  void input.memberVisibility;
  void input.postPolicy;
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

export {
  defaultDirectGroupDisplayName,
  validateGroupDisplayName,
};
