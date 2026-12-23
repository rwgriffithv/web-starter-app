import { isRecord } from "./guards";
import { validateGroupDisplayName } from "./message-sender";
import { getSiteConfig, setSiteConfigValues } from "./site-config";

/** Shared label token grammar (same pattern message-server validates). */
export const MESSAGE_LABEL_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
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

/** Reserved group token owned by the direct-group route, never a catalog label. */
export const MESSAGE_RESERVED_DIRECT_LABEL = "direct";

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
  memberLimit?: number;
}

export interface MessageThreadLabelConfig {
  label: string;
  displayName: string;
}

export interface MessageLabelCatalog {
  groups: MessageGroupLabelConfig[];
  threads: MessageThreadLabelConfig[];
}

export interface MessageLabelCatalogState {
  catalog: MessageLabelCatalog;
  warnings: string[];
  readable: boolean;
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
    },
    {
      label: "announcements",
      displayName: "Announcements",
      kind: "list",
      postPolicy: "owners",
      memberVisibility: "members",
      createPolicy: "admin",
    },
  ],
  threads: [{ label: "general", displayName: "General" }],
};

function hasOnlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isDisplayName(value: unknown): value is string {
  return validateGroupDisplayName(value).ok;
}

export function isMessageLabelToken(value: string): boolean {
  return MESSAGE_LABEL_PATTERN.test(value);
}

export function isReservedGroupLabel(label: string): boolean {
  return label === MESSAGE_RESERVED_DIRECT_LABEL;
}

const REMOVED_FIELDS = ["defaultForwardToEmail"] as const;

function parseGroupConfig(
  value: unknown,
  index: number,
  warnings: string[],
): MessageGroupLabelConfig | null {
  const allowed = new Set([
    "label",
    "displayName",
    "kind",
    "postPolicy",
    "memberVisibility",
    "createPolicy",
    "memberLimit",
    ...REMOVED_FIELDS,
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    throw new MessageLabelCatalogError(`groups[${index}] must be an object with known fields`);
  }
  for (const removed of REMOVED_FIELDS) {
    if (Object.hasOwn(value, removed)) {
      warnings.push(
        `groups[${index}].${removed} was removed by the notification-preferences update and is ignored until you re-save the catalog.`,
      );
    }
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    throw new MessageLabelCatalogError(`groups[${index}].label must be a lowercase label token`);
  }
  if (isReservedGroupLabel(value.label)) {
    warnings.push(
      `groups[${index}] uses reserved label "${MESSAGE_RESERVED_DIRECT_LABEL}" and is not offered as a general group label.`,
    );
    return null;
  }
  if (!isDisplayName(value.displayName)) {
    throw new MessageLabelCatalogError(
      `groups[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} characters`,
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
  const displayName = validateGroupDisplayName(value.displayName);
  if (!displayName.ok) {
    throw new MessageLabelCatalogError(`groups[${index}].displayName is invalid`);
  }
  const label = value.label;
  return {
    label,
    displayName: displayName.value,
    kind: value.kind,
    postPolicy: value.postPolicy,
    memberVisibility: value.memberVisibility,
    createPolicy: value.createPolicy,
    ...(memberLimit === undefined ? {} : { memberLimit }),
  };
}

function parseThreadConfig(value: unknown, index: number, warnings: string[]): MessageThreadLabelConfig {
  const allowed = new Set(["label", "displayName", ...REMOVED_FIELDS]);
  if (!isRecord(value) || !hasOnlyKeys(value, allowed)) {
    throw new MessageLabelCatalogError(`threads[${index}] must be an object with known fields`);
  }
  for (const removed of REMOVED_FIELDS) {
    if (Object.hasOwn(value, removed)) {
      warnings.push(
        `threads[${index}].${removed} was removed by the notification-preferences update and is ignored until you re-save the catalog.`,
      );
    }
  }
  if (typeof value.label !== "string" || !MESSAGE_LABEL_PATTERN.test(value.label)) {
    throw new MessageLabelCatalogError(`threads[${index}].label must be a lowercase label token`);
  }
  if (!isDisplayName(value.displayName)) {
    throw new MessageLabelCatalogError(
      `threads[${index}].displayName must be 1–${MESSAGE_LABEL_DISPLAY_NAME_MAX} characters`,
    );
  }
  const displayName = validateGroupDisplayName(value.displayName);
  if (!displayName.ok) {
    throw new MessageLabelCatalogError(`threads[${index}].displayName is invalid`);
  }
  return { label: value.label, displayName: displayName.value };
}

/**
 * Parse and validate the bounded label catalog. Legacy removed fields are
 * normalized away with warnings; no automatic stored rewrite is performed.
 */
export function parseMessageLabelCatalogDetailed(
  raw: string | null | undefined,
): MessageLabelCatalogState {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return { catalog: cloneCatalog(DEFAULT_MESSAGE_LABEL_CATALOG), warnings: [], readable: true };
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
  const warnings: string[] = [];
  const groups: MessageGroupLabelConfig[] = [];
  parsed.groups.forEach((entry, index) => {
    const parsedGroup = parseGroupConfig(entry, index, warnings);
    if (parsedGroup !== null) groups.push(parsedGroup);
  });
  const threads = parsed.threads.map((entry, index) =>
    parseThreadConfig(entry, index, warnings),
  );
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
  return { catalog: { groups, threads }, warnings, readable: true };
}

/** Parse and validate the bounded JSON label catalog (unknown fields rejected). */
export function parseMessageLabelCatalog(raw: string | null | undefined): MessageLabelCatalog {
  return parseMessageLabelCatalogDetailed(raw).catalog;
}

function cloneCatalog(catalog: MessageLabelCatalog): MessageLabelCatalog {
  return {
    groups: catalog.groups.map((group) => ({ ...group })),
    threads: catalog.threads.map((thread) => ({ ...thread })),
  };
}

/**
 * Read the stored catalog with warnings. Malformed stored data falls back to
 * defaults with an admin-visible warning; it is never automatically rewritten.
 */
export function getMessageLabelCatalogState(): MessageLabelCatalogState {
  try {
    return parseMessageLabelCatalogDetailed(getSiteConfig(MESSAGE_LABELS_CONFIG_KEY));
  } catch {
    return {
      catalog: cloneCatalog(DEFAULT_MESSAGE_LABEL_CATALOG),
      warnings: [
        "The stored label catalog could not be read; built-in defaults are shown. Re-save the catalog to replace it.",
      ],
      readable: false,
    };
  }
}

/** Read the stored catalog; malformed stored data falls back safely to defaults. */
export function getMessageLabelCatalog(): MessageLabelCatalog {
  return getMessageLabelCatalogState().catalog;
}

export function findGroupLabelConfig(
  catalog: MessageLabelCatalog,
  label: string,
): MessageGroupLabelConfig | null {
  return catalog.groups.find((config) => config.label === label) ?? null;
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

/** Validate and atomically persist the normalized catalog and non-admin cap together. */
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
