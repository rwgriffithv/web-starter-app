import {
  mintCapability,
  type CapabilityResult,
  type MintCapabilityOptions,
} from "./auth-client";
import {
  MESSAGE_PURPOSE_ADDRESS,
  MESSAGE_PURPOSE_READ,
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
 * Request a least-privilege read capability for one mailbox only. "both" is
 * rejected: each route mints the single box it needs.
 */
export async function mintMessageReadCapability(
  sessionToken: string,
  box: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  if (box !== "inbox" && box !== "outbox") {
    throw new MessageCapabilityError("invalid message read box");
  }
  const claims: JsonRecord = { box };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_READ,
    claims,
    undefined,
    mintOptions(options),
  );
}

/**
 * Request the single-recipient send capability. There is no caller-supplied
 * recipient count; every point-to-point send mints `max_recipients: 1`.
 */
export async function mintMessageSendCapability(
  sessionToken: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  const claims: JsonRecord = { max_recipients: 1 };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_SEND,
    claims,
    undefined,
    mintOptions(options),
  );
}

/** Request forwarding address/preference management for the signed-in user. */
export async function mintMessageAddressCapability(
  sessionToken: string,
  options: MessageCapabilityOptions = {},
): Promise<CapabilityResult> {
  requireSessionToken(sessionToken);
  const claims: JsonRecord = { action: "manage" };
  return mintCapability(
    sessionToken,
    MESSAGE_PURPOSE_ADDRESS,
    claims,
    undefined,
    mintOptions(options),
  );
}
