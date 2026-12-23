/**
 * Server-only orchestration helpers shared by message pages and Server Actions.
 * Handles envelope composition/validation, prepared-send reservation, E2EE
 * readiness checks, and authorized server-side decoding. Never store or log
 * private keys, recovery codes, or plaintext E2EE content.
 */
import { configuredClientId } from "./auth-client";
import {
  MessageCryptoStoreError,
  getCryptoGroupWrapCoverage,
  reservePreparedSend,
} from "./message-crypto-store";
import {
  MessageProtocolError,
  decodeContentEnvelope,
  validateMessageStructuredPayload,
  validateNotificationPath,
  type MessageContentProtection,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";
import {
  encryptManagedEnvelope,
  encryptPlaintextEnvelope,
  readServerReadableEnvelope,
  type EnvelopeRouteContext,
} from "./message-content-crypto";
import {
  MessageServiceError,
  getGroup,
  listGroupMembers,
  type Message,
  type MessageGroup,
  type MessageEnvelopeInput,
} from "./message-client";
import { messageSendRequestHash } from "./message-crypto-protocol";
import { getCryptoReadiness } from "./message-crypto-store";
import { getSessionToken } from "./auth";
import type { AppUser } from "./auth";
import {
  canPostInGroup,
  groupAccessMode,
  type GroupAccessMode,
} from "./message-groups";
import { sanitizeSenderDisplayName } from "./message-sender";
import type { StoredGroupWrap } from "./message-crypto-store";
import type { MessageWrapFields } from "./message-crypto-protocol";

export function messageSourceApp(): string {
  return configuredClientId();
}

export function senderNameForUser(user: Pick<AppUser, "name" | "username">): string | undefined {
  const candidate = user.name && user.name.trim() !== "" ? user.name : user.username;
  return sanitizeSenderDisplayName(candidate) ?? undefined;
}

export function isValidEnvelopeForProtection(
  envelope: unknown,
  protection: MessageContentProtection,
): envelope is string {
  if (typeof envelope !== "string" || envelope.length < 1) return false;
  try {
    const decoded = decodeContentEnvelope(envelope);
    return decoded.body.protection === protection;
  } catch {
    return false;
  }
}

export function assertEnvelopeForProtection(
  envelope: unknown,
  protection: MessageContentProtection,
): string {
  if (!isValidEnvelopeForProtection(envelope, protection)) {
    throw new MessageProtocolError("invalid_envelope", "content envelope does not match protection");
  }
  return envelope;
}

export async function composeServerEnvelope(input: {
  protection: Exclude<MessageContentProtection, "e2ee">;
  payload: MessageStructuredPayload;
  groupId?: string;
  rootMessageId?: string;
}): Promise<string> {
  const payload = validateMessageStructuredPayload(input.payload);
  if (input.protection === "plaintext") {
    return encryptPlaintextEnvelope(payload);
  }
  const route: EnvelopeRouteContext = {
    sourceApp: messageSourceApp(),
    ...(input.groupId === undefined ? {} : { groupId: input.groupId }),
    ...(input.rootMessageId === undefined ? {} : { rootMessageId: input.rootMessageId }),
  };
  return encryptManagedEnvelope(payload, route);
}

export interface PreparedMessageInput {
  authSub: string;
  route: string;
  idempotencyKey: string;
  contentProtection: MessageContentProtection;
  contentEnvelope: string;
  notificationPath?: string;
  hash: {
    groupId?: string | null;
    rootMessageId?: string | null;
    threadId?: string | null;
    replyToMessageId?: string | null;
    recipients?: readonly string[];
    audienceId?: string | null;
  };
}

export type PreparedMessageResult =
  | { ok: true; envelopeInput: MessageEnvelopeInput; requestHash: string }
  | { ok: false; code: "idempotency_conflict" | "prepared_expired"; message: string };

/** Validate/hash/reserve a prepared send before forwarding to the service. */
export async function reservePreparedMessage(
  input: PreparedMessageInput,
): Promise<PreparedMessageResult> {
  assertEnvelopeForProtection(input.contentEnvelope, input.contentProtection);
  let notificationPath: string | undefined;
  if (input.notificationPath !== undefined) {
    try {
      notificationPath = validateNotificationPath(input.notificationPath);
    } catch (error) {
      if (error instanceof MessageProtocolError) {
        return {
          ok: false,
          code: "prepared_expired",
          message: "The notification link is invalid.",
        };
      }
      throw error;
    }
  }
  const requestHash = await messageSendRequestHash({
    sourceApp: messageSourceApp(),
    groupId: input.hash.groupId ?? null,
    rootMessageId: input.hash.rootMessageId ?? null,
    threadId: input.hash.threadId ?? null,
    replyToMessageId: input.hash.replyToMessageId ?? null,
    ...(input.hash.recipients === undefined ? {} : { recipients: input.hash.recipients }),
    audienceId: input.hash.audienceId ?? null,
    contentProtection: input.contentProtection,
    contentEnvelope: input.contentEnvelope,
    notificationPath: notificationPath ?? null,
  });
  let result;
  try {
    result = reservePreparedSend({
      authSub: input.authSub,
      route: input.route,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      contentProtection: input.contentProtection,
      contentEnvelope: input.contentEnvelope,
      ...(notificationPath === undefined ? {} : { notificationPath }),
    });
  } catch (error) {
    if (error instanceof MessageCryptoStoreError) {
      return { ok: false, code: "prepared_expired", message: error.message };
    }
    throw error;
  }
  if (result.status === "conflict") {
    return {
      ok: false,
      code: "idempotency_conflict",
      message: "This message request changed in another tab or device. Reload and try again.",
    };
  }
  if (result.status === "expired") {
    return {
      ok: false,
      code: "prepared_expired",
      message: "This draft request expired. Regenerate the message and try again.",
    };
  }
  const prepared = result.prepared;
  return {
    ok: true,
    requestHash,
    envelopeInput: {
      idempotencyKey: prepared.idempotencyKey,
      contentProtection: prepared.contentProtection,
      contentEnvelope: prepared.contentEnvelope,
      ...(prepared.notificationPath === null
        ? {}
        : { notificationPath: prepared.notificationPath }),
    },
  };
}

/** Safe relative notification path for a conversation route. */
export function conversationNotificationPath(groupId: string): string {
  return validateNotificationPath(`/messages/conversations/${encodeURIComponent(groupId)}`);
}

export function threadNotificationPath(threadId: string): string {
  return validateNotificationPath(`/messages/threads/${encodeURIComponent(threadId)}`);
}

export interface ConversationAccess {
  group: MessageGroup;
  mode: GroupAccessMode;
  membershipRole: "owner" | "member" | null;
  readScope: "member" | "all";
}

/**
 * Resolve a conversation for the signed-in viewer: members use member scope;
 * admins who are not members fall back to read-only all-group visibility.
 */
export async function getConversationForViewer(
  token: string,
  user: Pick<AppUser, "sub" | "role">,
  groupId: string,
): Promise<ConversationAccess | null> {
  let memberGroup: MessageGroup | null = null;
  try {
    memberGroup = (await getGroup(token, "member", groupId)).group;
  } catch (error) {
    if (!(error instanceof MessageServiceError) || (error.status !== 404 && error.status !== 403)) {
      throw error;
    }
  }
  if (memberGroup && memberGroup.role !== null) {
    return {
      group: memberGroup,
      mode: groupAccessMode({ role: user.role, membershipRole: memberGroup.role }),
      membershipRole: memberGroup.role,
      readScope: "member",
    };
  }
  if (user.role === "admin") {
    try {
      const allGroup = (await getGroup(token, "all", groupId)).group;
      const membershipRole = allGroup.role;
      return {
        group: allGroup,
        mode: groupAccessMode({ role: user.role, membershipRole }),
        membershipRole,
        readScope: "all",
      };
    } catch (error) {
      if (!(error instanceof MessageServiceError) || (error.status !== 404 && error.status !== 403)) {
        throw error;
      }
    }
  }
  return null;
}

export async function listAllGroupMembers(
  token: string,
  scope: "member" | "all",
  groupId: string,
): Promise<string[]> {
  const members: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page += 1) {
    const result = await listGroupMembers(token, scope, groupId, {
      limit: 200,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const member of result.members) members.push(member.authSub);
    if (result.nextCursor === undefined) return members;
    cursor = result.nextCursor;
  }
  throw new MessageServiceError({
    source: "message",
    status: 0,
    code: "invalid_response",
  });
}

export interface E2eeGroupReadiness {
  roster: string[];
  coverageComplete: boolean;
  present: number;
  required: number;
  missingCount: number;
  staleCount: number;
}

export async function getE2eeGroupReadiness(
  token: string,
  groupId: string,
  scope: "member" | "all" = "member",
): Promise<E2eeGroupReadiness> {
  const roster = await listAllGroupMembers(token, scope, groupId);
  const coverage = getCryptoGroupWrapCoverage(groupId, roster);
  return {
    roster,
    coverageComplete: coverage.complete,
    present: coverage.present,
    required: coverage.required,
    missingCount: coverage.missingCount,
    staleCount: coverage.staleCount,
  };
}

export { getCryptoReadiness };

/** Strip app-only timestamps before passing a wrap to browser crypto code. */
export function toClientWrap(wrap: StoredGroupWrap | null): MessageWrapFields | null {
  if (wrap === null) return null;
  return {
    groupId: wrap.groupId,
    recipientAuthSub: wrap.recipientAuthSub,
    suite: wrap.suite,
    recipientFingerprint: wrap.recipientFingerprint,
    ephemeralPublicKey: wrap.ephemeralPublicKey,
    nonce: wrap.nonce,
    wrappedKey: wrap.wrappedKey,
    createdByAuthSub: wrap.createdByAuthSub,
  };
}

export type ServerMessageContent =
  | { kind: "decoded"; protection: "plaintext" | "managed"; payload: MessageStructuredPayload }
  | { kind: "e2ee"; protection: "e2ee"; envelope: string }
  | { kind: "metadata"; protection: MessageContentProtection };

/**
 * Decode plaintext/managed envelopes on authorized server surfaces. E2EE is
 * returned as opaque ciphertext for client-side decryption only.
 */
export async function decodeMessageForServerView(
  message: Message,
  options: { rootMessageId?: string } = {},
): Promise<ServerMessageContent> {
  if (message.contentEnvelope === undefined) {
    return { kind: "metadata", protection: message.contentProtection };
  }
  if (message.contentProtection === "e2ee") {
    return { kind: "e2ee", protection: "e2ee", envelope: message.contentEnvelope };
  }
  const route: EnvelopeRouteContext = {
    sourceApp: message.sourceApp,
    ...(message.groupId === undefined ? {} : { groupId: message.groupId }),
    ...(options.rootMessageId === undefined
      ? {}
      : { rootMessageId: options.rootMessageId }),
  };
  const readable = await readServerReadableEnvelope(message.contentEnvelope, route);
  if (readable.protection === "e2ee") {
    return { kind: "e2ee", protection: "e2ee", envelope: message.contentEnvelope };
  }
  if (readable.payload === null) {
    return { kind: "metadata", protection: message.contentProtection };
  }
  if (message.contentProtection !== readable.protection) {
    throw new MessageProtocolError("invalid_envelope", "envelope protection mismatch");
  }
  return { kind: "decoded", protection: readable.protection, payload: readable.payload };
}

/** Current session token + user convenience used by Server Actions. */
export async function requireUserSession(): Promise<
  | { ok: true; token: string; user: AppUser }
  | { ok: false }
> {
  const { getCurrentUser } = await import("./auth");
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) return { ok: false };
  return { ok: true, token, user };
}

export function canUserPostInConversation(access: ConversationAccess): boolean {
  return canPostInGroup({
    role: access.mode === "admin_read_only" ? "admin" : "guest",
    membershipRole: access.membershipRole,
    postPolicy: access.group.postPolicy,
    isActiveMember: access.membershipRole !== null,
  });
}
