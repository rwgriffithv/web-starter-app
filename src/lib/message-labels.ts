import { getSiteConfig, setSiteConfig, setSiteConfigValues } from "./site-config";

/** Shared label token grammar (same pattern message-server validates). */
export const MESSAGE_LABEL_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
/** Reserved prefix for system/admin broadcast groups. */
export const MESSAGE_BROADCAST_LABEL_PREFIX = "bc-";
/** Config keys the message UI owns (no schema migration). */
export const MESSAGE_LABELS_CONFIG_KEY = "message_labels";
export const MESSAGE_GROUP_NON_ADMIN_CAP_KEY = "message_group_max_non_admin_members";
export const MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT = 20;
export const MESSAGE_GROUP_NON_ADMIN_CAP_MIN = 1;
export const MESSAGE_GROUP_NON_ADMIN_CAP_MAX = 1_000;
export const MESSAGE_GROUP_MEMBER_LIMIT_MAX = 1_000_000;
export const MESSAGE_LABEL_CATALOG_MAX_GROUPS = 50;
export const MESSAGE_LABEL_CATALOG_MAX_THREADS = 50;
export const MESSAGE_LABEL_DISPLAY_NAME_MAX = 80;

export type MessageGroupKind = "list" | "room";
export type MessagePostPolicy = "members" | "owners";
export type MessageMemberVisibility = "members" | "owners";
export type MessageGroupCreatePolicy = "admin" | "users";

export interface MessageGroupLabelConfig {
  label: string;
  displayName: string;
  kind: MessageGroupKind;
  postPolicy: MessagePostPolicy;
  memberVisibility: MessageMemberVisibility;
  createPolicy: MessageGroupCreatePolicy;
  defaultForwardToEmail: boolean;
  memberLimit?: number;
}

export interface MessageThreadLabelConfig {
  label: string;
  displayName: string;
  defaultForwardToEmail: boolean;
}

export interface MessageLabelCatalog {
  groups: MessageGroupLabelConfig[];
  threads: MessageThreadLabelConfig[];
}

export class MessageLabelCatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessageLabelCatalogError";
  }
}

export const DEFAULT_MESSAGE_LABEL_CATALOG: MessageLabelCatalog = {
  groups: [
    {
      label: "general",
      displayName: "General",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
      defaultForwardToEmail: false,
    },
    {
      label: "announcements",
      displayName: "Announcements",
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "members",
      createPolicy: "admin",
      defaultForwardToEmail: false,
    },
  ],
  threads: [{ label: "general", displayName: "General", defaultForwardToEmail: false }],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isDisplayName(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  const bytes = Buffer.byteLength(trimmed, "utf8");
  return trimmed.length > 0 && bytes <= MESSAGE_LABEL_DISPLAY_NAME_MAX;
}

function isReservedLabel(label: string): boolean {
  return label.startsWith(MESSAGE_BROADCAST_LABEL_PREFIX);
}

export function isMessageLabelToken(value: string): boolean {
  return MESSAGE_LABEL_PATTERN.test(value) && !isReservedLabel(value);
}

function parseGroupConfig(value: unknown, index: number): MessageGroupLabelConfig {
  const allowed = new Set([
    "label",
    "displayName",
    "kind",
    "postPolicy",
    "memberVisibility",
    "createPolicy",
    "defaultForwardToEmail",
    "memberLimit",
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    throw new MessageLabelCatalogError(`groups[${index}] must be an object with known fields`);
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    throw new MessageLabelCatalogError(`groups[${index}].label must be a lowercase label token`);
  }
  if (isReservedLabel(value.label)) {
    throw new MessageLabelCatalogError(
      `groups[${index}].label "${value.label}" uses the reserved "${MESSAGE_BROADCAST_LABEL_PREFIX}" prefix`,
    );
  }
  if (!isDisplayName(value.displayName)) {
    throw new MessageLabelCatalogError(
      `groups[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} bytes`,
    );
  }
  if (value.kind !== "list" && value.kind !== "room") {
    throw new MessageLabelCatalogError(`groups[${index}].kind must be list or room`);
  }
  if (value.postPolicy !== "members" && value.postPolicy !== "owners") {
    throw new MessageLabelCatalogError(`groups[${index}].postPolicy must be members or owners`);
  }
  if (value.memberVisibility !== "members" && value.memberVisibility !== "owners") {
    throw new MessageLabelCatalogError(
      `groups[${index}].memberVisibility must be members or owners`,
    );
  }
  if (value.createPolicy !== "admin" && value.createPolicy !== "users") {
    throw new MessageLabelCatalogError(`groups[${index}].createPolicy must be admin or users`);
  }
  if (typeof value.defaultForwardToEmail !== "boolean") {
    throw new MessageLabelCatalogError(
      `groups[${index}].defaultForwardToEmail must be a boolean`,
    );
  }
  let memberLimit: number | undefined;
  if (value.memberLimit !== undefined) {
    if (
      typeof value.memberLimit !== "number" ||
      !Number.isInteger(value.memberLimit) ||
      value.memberLimit < 1 ||
      value.memberLimit > MESSAGE_GROUP_MEMBER_LIMIT_MAX
    ) {
      throw new MessageLabelCatalogError(
        `groups[${index}].memberLimit must be an integer 1–${MESSAGE_GROUP_MEMBER_LIMIT_MAX}`,
      );
    }
    memberLimit = value.memberLimit;
  }
  return {
    label: value.label,
    displayName: value.displayName.trim(),
    kind: value.kind,
    postPolicy: value.postPolicy,
    memberVisibility: value.memberVisibility,
    createPolicy: value.createPolicy,
    defaultForwardToEmail: value.defaultForwardToEmail,
    ...(memberLimit === undefined ? {} : { memberLimit }),
  };
}

function parseThreadConfig(value: unknown, index: number): MessageThreadLabelConfig {
  const allowed = new Set(["label", "displayName", "defaultForwardToEmail"]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    throw new MessageLabelCatalogError(`threads[${index}] must be an object with known fields`);
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    throw new MessageLabelCatalogError(`threads[${index}].label must be a lowercase label token`);
  }
  if (isReservedLabel(value.label)) {
    throw new MessageLabelCatalogError(
      `threads[${index}].label "${value.label}" uses the reserved "${MESSAGE_BROADCAST_LABEL_PREFIX}" prefix`,
    );
  }
  if (!isDisplayName(value.displayName)) {
    throw new MessageLabelCatalogError(
      `threads[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} bytes`,
    );
  }
  if (typeof value.defaultForwardToEmail !== "boolean") {
    throw new MessageLabelCatalogError(
      `threads[${index}].defaultForwardToEmail must be a boolean`,
    );
  }
  return {
    label: value.label,
    displayName: value.displayName.trim(),
    defaultForwardToEmail: value.defaultForwardToEmail,
  };
}

/** Parse and validate the bounded JSON label catalog (unknown fields rejected). */
export function parseMessageLabelCatalog(raw: string | null | undefined): MessageLabelCatalog {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return cloneCatalog(DEFAULT_MESSAGE_LABEL_CATALOG);
  }
  if (raw.length > 64 * 1024) {
    throw new MessageLabelCatalogError("label catalog is too large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MessageLabelCatalogError("label catalog must be valid JSON");
  }
  if (!isRecord(parsed) || !hasOnlyKeys(parsed, new Set(["groups", "threads"]))) {
    throw new MessageLabelCatalogError("label catalog must contain only groups and threads");
  }
  if (!Array.isArray(parsed.groups) || !Array.isArray(parsed.threads)) {
    throw new MessageLabelCatalogError("label catalog groups and threads must be arrays");
  }
  if (
    parsed.groups.length > MESSAGE_LABEL_CATALOG_MAX_GROUPS ||
    parsed.threads.length > MESSAGE_LABEL_CATALOG_MAX_THREADS
  ) {
    throw new MessageLabelCatalogError("label catalog has too many entries");
  }
  const groups = parsed.groups.map(parseGroupConfig);
  const threads = parsed.threads.map(parseThreadConfig);
  const seenGroups = new Set<string>();
  for (const group of groups) {
    if (seenGroups.has(group.label)) {
      throw new MessageLabelCatalogError(`duplicate group label "${group.label}"`);
    }
    seenGroups.add(group.label);
  }
  const seenThreads = new Set<string>();
  for (const thread of threads) {
    if (seenThreads.has(thread.label)) {
      throw new MessageLabelCatalogError(`duplicate thread label "${thread.label}"`);
    }
    seenThreads.add(thread.label);
  }
  return { groups, threads };
}

function cloneCatalog(catalog: MessageLabelCatalog): MessageLabelCatalog {
  return {
    groups: catalog.groups.map((group) => ({ ...group })),
    threads: catalog.threads.map((thread) => ({ ...thread })),
  };
}

export function serializeMessageLabelCatalog(catalog: MessageLabelCatalog): string {
  return JSON.stringify(catalog, null, 2);
}

/** Read the stored catalog; malformed stored data falls back safely to defaults. */
export function getMessageLabelCatalog(): MessageLabelCatalog {
  try {
    return parseMessageLabelCatalog(getSiteConfig(MESSAGE_LABELS_CONFIG_KEY));
  } catch {
    return cloneCatalog(DEFAULT_MESSAGE_LABEL_CATALOG);
  }
}

export function setMessageLabelCatalog(catalog: MessageLabelCatalog): void {
  const validated = parseMessageLabelCatalog(JSON.stringify(catalog));
  setSiteConfig(MESSAGE_LABELS_CONFIG_KEY, JSON.stringify(validated));
}

export function findGroupLabelConfig(
  catalog: MessageLabelCatalog,
  label: string,
): MessageGroupLabelConfig | null {
  return catalog.groups.find((config) => config.label === label) ?? null;
}

export function findThreadLabelConfig(
  catalog: MessageLabelCatalog,
  label: string,
): MessageThreadLabelConfig | null {
  return catalog.threads.find((config) => config.label === label) ?? null;
}

export function parseMessageGroupNonAdminCap(raw: string | null | undefined): number {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new MessageLabelCatalogError("non-admin group member cap must be an integer");
  }
  const value = Number(raw.trim());
  if (
    !Number.isSafeInteger(value) ||
    value < MESSAGE_GROUP_NON_ADMIN_CAP_MIN ||
    value > MESSAGE_GROUP_NON_ADMIN_CAP_MAX
  ) {
    throw new MessageLabelCatalogError(
      `non-admin group member cap must be ${MESSAGE_GROUP_NON_ADMIN_CAP_MIN}–${MESSAGE_GROUP_NON_ADMIN_CAP_MAX}`,
    );
  }
  return value;
}

export function getMessageGroupNonAdminCap(): number {
  try {
    return parseMessageGroupNonAdminCap(getSiteConfig(MESSAGE_GROUP_NON_ADMIN_CAP_KEY));
  } catch {
    return MESSAGE_GROUP_NON_ADMIN_CAP_DEFAULT;
  }
}

export function setMessageGroupNonAdminCap(value: number): void {
  const normalized = parseMessageGroupNonAdminCap(String(value));
  setSiteConfig(MESSAGE_GROUP_NON_ADMIN_CAP_KEY, String(normalized));
}

/** Validate and atomically persist the label catalog and non-admin cap together. */
export function setMessageLabelConfig(
  catalog: MessageLabelCatalog,
  nonAdminCap: number | string,
): void {
  const normalizedCap = parseMessageGroupNonAdminCap(String(nonAdminCap));
  const validated = parseMessageLabelCatalog(JSON.stringify(catalog));
  setSiteConfigValues([
    { key: MESSAGE_GROUP_NON_ADMIN_CAP_KEY, value: String(normalizedCap) },
    { key: MESSAGE_LABELS_CONFIG_KEY, value: JSON.stringify(validated) },
  ]);
}
