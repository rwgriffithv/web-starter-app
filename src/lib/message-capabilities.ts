import {
  mintCapability,
  type CapabilityResult,
  type MintCapabilityOptions,
} from "./auth-client";
import {
  MESSAGE_MAX_GROUP_MEMBERS,
  MESSAGE_MAX_RECIPIENTS,
  MESSAGE_PURPOSE_BOX,
  MESSAGE_PURPOSE_GROUP_MANAGE,
  MESSAGE_PURPOSE_MODERATION,
  MESSAGE_PURPOSE_NOTIFICATIONS,
  MESSAGE_PURPOSE_SEND,
} from "./message-contract";
import type { JsonRecord } from "./guards";

export class MessageCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessageCapabilityError";
  }
}

export interface MessageCapabilityOptions {
  timeoutMs?: number;
}

function mintOptions(options: MessageCapabilityOptions): MintCapabilityOptions {
  return options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs };
}

function requireSessionToken(sessionToken: string): void {
  if (sessionToken.trim() === "") {
    throw new MessageCapabilityError("missing session token");
  }
}

/**
 * Request a least-privilege box capability for one mailbox only. "both" is
 * rejected here: each route mints the single box it needs (sender retry uses
 * `outbox`).
 */
export async function mintMessageBoxCapability(
  sessionToken: string,
  box: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  if (box !== "inbox" && box !== "outbox") {
    throw new MessageCapabilityError("invalid message box");
  }
  const claims: JsonRecord = { box };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_BOX,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request a read-only capability for durable groups/threads. Direct mailbox
 * reads keep mintMessageBoxCapability; group/thread routes require
 * `group_scope` and use `box: "none"` so the grant cannot read mailboxes.
 * Admin read-all additionally sets `group_scope: "all"`; writes never use it.
 */
export async function mintMessageGroupReadCapability(
  sessionToken: string,
  scope: "member" | "all",
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  if (scope !== "member" && scope !== "all") {
    throw new MessageCapabilityError("invalid message group scope");
  }
  const claims: JsonRecord = { box: "none", group_scope: scope };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_BOX,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request a unified send capability with a total delivery budget. Direct
 * point-to-point sends mint the default budget of 1; conversation sends pass
 * a validated budget bounded by the runtime group recipient setting.
 */
export async function mintMessageSendCapability(
  sessionToken: string,
  maxRecipients: number = 1,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  if (
    !Number.isInteger(maxRecipients) ||
    maxRecipients < 1 ||
    maxRecipients > MESSAGE_MAX_RECIPIENTS
  ) {
    throw new MessageCapabilityError("invalid message send budget");
  }
  const claims: JsonRecord = { max_recipients: maxRecipients };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_SEND,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request group create/update/delete/membership management. Only `owned`
 * scope exists.
 */
export async function mintMessageGroupManageCapability(
  sessionToken: string,
  scope: "owned",
  maxMembers: number,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  if (scope !== "owned") {
    throw new MessageCapabilityError("invalid message group manage scope");
  }
  if (
    !Number.isInteger(maxMembers) ||
    maxMembers < 1 ||
    maxMembers > MESSAGE_MAX_GROUP_MEMBERS
  ) {
    throw new MessageCapabilityError("invalid message group member budget");
  }
  const claims: JsonRecord = { scope, max_members: maxMembers };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_GROUP_MANAGE,
    claims,
    undefined,
    mintOptions(options),
  );
}

/** Request notification address/preference management for the signed-in user. */
export async function mintMessageNotificationsCapability(
  sessionToken: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  const claims: JsonRecord = { action: "manage" };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_NOTIFICATIONS,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request the self-scoped moderation status capability. The claim restricts
 * the grant to `action: "status"`; the service scopes every operation to the
 * verified subject.
 */
export async function mintMessageModerationStatusCapability(
  sessionToken: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  const claims: JsonRecord = { action: "status" };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_MODERATION,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request the self-scoped moderation acknowledge capability. The claim
 * restricts the grant to `action: "acknowledge"`; the warning id is scoped
 * server-side to the verified subject.
 */
export async function mintMessageModerationAcknowledgeCapability(
  sessionToken: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  const claims: JsonRecord = { action: "acknowledge" };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_MODERATION,
    claims,
    undefined,
    mintOptions(options),
  );
}
