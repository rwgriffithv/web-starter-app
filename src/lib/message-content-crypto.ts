/**
 * Server-only app-managed (managed) and plaintext envelope cryptography.
 * Never import this module into Client Components or browser bundles.
 */
import {
  MESSAGE_BACKUP_NONCE_BYTES,
  MESSAGE_MANAGED_SUITE,
  MessageProtocolError,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  decodeBase64UrlStrict,
  decodeContentEnvelope,
  encodeContentEnvelope,
  encodePayloadAad,
  utf8DecodeStrict,
  utf8Encode,
  validateMessageStructuredPayload,
  writeCanonicalPayloadJson,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";

export class MessageContentKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessageContentKeyError";
  }
}

const CONTENT_KEY_PATTERN = /^[0-9a-f]{64}$/;

export interface EnvelopeRouteContext {
  sourceApp: string;
  groupId?: string;
  rootMessageId?: string;
}

/** Strict 32-byte hex key loader. Missing or malformed keys fail closed. */
export function loadMessageContentKey(): Uint8Array<ArrayBuffer> {
  const raw = process.env.MESSAGE_CONTENT_KEY;
  if (typeof raw !== "string" || !CONTENT_KEY_PATTERN.test(raw)) {
    throw new MessageContentKeyError(
      "MESSAGE_CONTENT_KEY is missing or is not 64 lowercase hex characters",
    );
  }
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(raw.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function isMessageContentKeyConfigured(): boolean {
  try {
    loadMessageContentKey();
    return true;
  } catch {
    return false;
  }
}

async function importManagedKey(): Promise<CryptoKey> {
  const keyBytes = loadMessageContentKey();
  return globalThis.crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}

function randomNonce(): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(MESSAGE_BACKUP_NONCE_BYTES);
  globalThis.crypto.getRandomValues(nonce);
  return nonce;
}

function canonicalPayloadText(payload: MessageStructuredPayload): string {
  return writeCanonicalPayloadJson(validateMessageStructuredPayload(payload));
}

/** Encrypt one validated payload into a managed envelope. */
export async function encryptManagedEnvelope(
  payload: MessageStructuredPayload,
  route: EnvelopeRouteContext,
): Promise<string> {
  const payloadBytes = utf8Encode(canonicalPayloadText(payload));
  const key = await importManagedKey();
  const nonce = randomNonce();
  const aad = encodePayloadAad({
    protection: "managed",
    suite: MESSAGE_MANAGED_SUITE,
    sourceApp: route.sourceApp,
    ...(route.groupId === undefined ? {} : { groupId: route.groupId }),
    ...(route.rootMessageId === undefined ? {} : { rootMessageId: route.rootMessageId }),
  });
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
      key,
      payloadBytes,
    ),
  );
  return encodeContentEnvelope(
    buildEncryptedEnvelopeBody({
      protection: "managed",
      suite: MESSAGE_MANAGED_SUITE,
      nonce,
      ciphertext,
    }),
  );
}

/** Decrypt and validate a managed envelope. Wrong key/route/protection fails closed. */
export async function decryptManagedEnvelope(
  envelope: string,
  route: EnvelopeRouteContext,
): Promise<MessageStructuredPayload> {
  const decoded = decodeContentEnvelope(envelope);
  if (decoded.body.protection !== "managed" || decoded.body.suite !== MESSAGE_MANAGED_SUITE) {
    throw new MessageProtocolError("invalid_envelope", "envelope is not a managed envelope");
  }
  const nonce = decodeBase64UrlStrict(decoded.body.nonce, "invalid_envelope");
  const ciphertext = decodeBase64UrlStrict(decoded.body.ciphertext, "invalid_envelope");
  const aad = encodePayloadAad({
    protection: "managed",
    suite: MESSAGE_MANAGED_SUITE,
    sourceApp: route.sourceApp,
    ...(route.groupId === undefined ? {} : { groupId: route.groupId }),
    ...(route.rootMessageId === undefined ? {} : { rootMessageId: route.rootMessageId }),
  });
  const key = await importManagedKey();
  let plaintext: ArrayBuffer;
  try {
    plaintext = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
      key,
      ciphertext,
    );
  } catch {
    throw new MessageProtocolError("invalid_envelope", "managed envelope could not be decrypted");
  }
  const text = utf8DecodeStrict(new Uint8Array(plaintext));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MessageProtocolError("invalid_payload", "decrypted payload is not valid JSON");
  }
  const payload = validateMessageStructuredPayload(parsed);
  if (canonicalPayloadText(payload) !== text) {
    throw new MessageProtocolError("invalid_payload", "decrypted payload is not canonical");
  }
  return payload;
}

/** Build and validate a plaintext envelope for app-generated content. */
export function encryptPlaintextEnvelope(payload: MessageStructuredPayload): string {
  return buildPlaintextEnvelope(payload);
}

export function decodePlaintextEnvelope(envelope: string): MessageStructuredPayload {
  const decoded = decodeContentEnvelope(envelope);
  if (decoded.body.protection !== "plaintext") {
    throw new MessageProtocolError("invalid_envelope", "envelope is not plaintext");
  }
  return decoded.body.payload;
}

export type ServerReadableEnvelope =
  | { protection: "plaintext"; payload: MessageStructuredPayload }
  | { protection: "managed"; payload: MessageStructuredPayload }
  | { protection: "e2ee"; payload: null };

/**
 * Decode plaintext and managed envelopes for authorized server-rendered views.
 * E2EE envelopes are deliberately left opaque; the browser decrypts locally.
 */
export async function readServerReadableEnvelope(
  envelope: string,
  route: EnvelopeRouteContext,
): Promise<ServerReadableEnvelope> {
  const decoded = decodeContentEnvelope(envelope);
  if (decoded.body.protection === "e2ee") {
    return { protection: "e2ee", payload: null };
  }
  if (decoded.body.protection === "plaintext") {
    return { protection: "plaintext", payload: decoded.body.payload };
  }
  return {
    protection: "managed",
    payload: await decryptManagedEnvelope(envelope, route),
  };
}
