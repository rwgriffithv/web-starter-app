import type {
  GroupAccessMode,
  GroupRole,
  MessageLabelCatalog,
  MessageThreadLabelConfig,
  PostPolicy,
  MemberVisibility,
} from "./types";

export const MESSAGE_RESERVED_DIRECT_LABEL = "direct";
export const DEFAULT_GROUP_MEMBER_LIMIT = 20;

export function isReservedGroupLabel(label: string): boolean {
  return label === MESSAGE_RESERVED_DIRECT_LABEL;
}

export function isMessageLabelToken(value: string): boolean {
  return /^[a-z][a-z0-9._-]{0,63}$/.test(value);
}

export function resolveGroupLabelView(
  label: string,
  catalog: MessageLabelCatalog | null | undefined,
): { label: string; displayName: string } {
  const config = catalog?.groups.find((item) => item.label === label) ?? null;
  return {
    label,
    displayName: config?.displayName ?? label,
  };
}

export function resolveThreadLabelView(
  label: string | undefined | null,
  catalog: MessageLabelCatalog | null | undefined,
): { label: string; displayName: string } | null {
  if (!label) return null;
  if (!isMessageLabelToken(label)) {
    return { label, displayName: "Uncategorized thread" };
  }
  const config = catalog?.threads.find((item) => item.label === label) ?? null;
  return { label, displayName: config?.displayName ?? label };
}

export function resolveThreadLabelConfig(
  label: string,
  catalog: MessageLabelCatalog | null | undefined,
): MessageThreadLabelConfig | null {
  return catalog?.threads.find((item) => item.label === label) ?? null;
}

export function canPostInGroup(input: {
  role: "admin" | "user";
  membershipRole: GroupRole | null;
  postPolicy: PostPolicy;
  isActiveMember?: boolean;
}): boolean {
  const active = input.isActiveMember ?? input.membershipRole !== null;
  if (!active) return false;
  if (input.postPolicy === "members") return true;
  return input.membershipRole === "owner";
}

export function canViewGroupMembers(input: {
  role: "admin" | "user";
  membershipRole: GroupRole | null;
  memberVisibility: MemberVisibility;
}): boolean {
  if (input.role === "admin") return true;
  if (input.membershipRole === "owner") return true;
  return input.membershipRole === "member" && input.memberVisibility === "members";
}

export function resolveGroupDisplayName(
  group: { label: string; displayName: string },
  catalog: MessageLabelCatalog | null | undefined,
): string {
  if (group.displayName !== "") return group.displayName;
  return resolveGroupLabelView(group.label, catalog).displayName;
}

export function accessModeLabel(mode: GroupAccessMode): string {
  switch (mode) {
    case "owner":
      return "Owner";
    case "member":
      return "Member";
    case "admin_read_only":
      return "Admin read-only";
    case "none":
      return "No access";
  }
}
