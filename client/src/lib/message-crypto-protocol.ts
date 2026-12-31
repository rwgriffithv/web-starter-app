/**
 * Client-safe canonical message protocol: fixed Preset A bounds, canonical
 * JSON encoding, opaque envelope shapes, protection and suite identifiers,
 * AAD recipes, identity/wrap/backup metadata bounds, and idempotency hash
 * input canonicalization. This module must not import server code or secrets.
 */

export const MESSAGE_PROTECTIONS = ["e2ee", "managed", "plaintext"] as const;
export type MessageContentProtection = (typeof MESSAGE_PROTECTIONS)[number];

export const MESSAGE_E2EE_SUITE = "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256";
export const MESSAGE_MANAGED_SUITE = "bcs1-aes256gcm";
export const MESSAGE_BACKUP_KDF = "PBKDF2-SHA-256";

/** Approved P8 Preset A fixed byte limits (never runtime configurable). */
export const MESSAGE_PAYLOAD_MAX_BYTES = 65_536;
export const MESSAGE_SUBJECT_MAX_BYTES = 200;
export const MESSAGE_BODY_MAX_BYTES = 16_384;
export const MESSAGE_DATA_MAX_BYTES = 16_384;
export const MESSAGE_ACTION_URL_MAX_BYTES = 2_048;
export const MESSAGE_SOURCE_REF_MAX_BYTES = 128;
export const MESSAGE_ENVELOPE_DECODED_MAX_BYTES = 131_072;
export const MESSAGE_ENVELOPE_ENCODED_MAX_CHARS = 174_763;
export const MESSAGE_NOTIFICATION_PATH_MAX_BYTES = 2_048;

export const MESSAGE_KIND_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const MESSAGE_FINGERPRINT_PATTERN = /^[0-9a-f]{64}$/;
export const MESSAGE_VISIBLE_REF_PATTERN = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;

export const MESSAGE_SENDER_DISPLAY_NAME_MAX = 128;
export const MESSAGE_GROUP_DISPLAY_NAME_MAX_CODE_POINTS = 80;
export const MESSAGE_GROUP_DISPLAY_NAME_MAX_BYTES = 320;

export const MESSAGE_BACKUP_SALT_MIN_BYTES = 16;
export const MESSAGE_BACKUP_SALT_MAX_BYTES = 32;
export const MESSAGE_BACKUP_NONCE_BYTES = 12;
export const MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES = 4_096;
export const MESSAGE_BACKUP_CIPHERTEXT_MAX_CHARS = 5_464;
export const MESSAGE_BACKUP_ITERATIONS_MIN = 600_000;
export const MESSAGE_BACKUP_ITERATIONS_MAX = 10_000_000;
export const MESSAGE_BACKUP_ITERATIONS_DEFAULT = 600_000;

export const MESSAGE_IDENTITY_KEY_BYTES = 32;
export const MESSAGE_IDENTITY_SIGNATURE_BYTES = 64;
export const MESSAGE_IDENTITY_MAX_BYTES = 1_024;
export const MESSAGE_WRAP_EPHEMERAL_KEY_BYTES = 32;
export const MESSAGE_WRAP_NONCE_BYTES = 12;
export const MESSAGE_WRAP_KEY_BYTES = 48;
export const MESSAGE_GROUP_KEY_BYTES = 32;

export type MessageProtocolErrorCode =
  | "invalid_payload"
  | "payload_too_large"
  | "invalid_envelope"
  | "envelope_too_large"
  | "invalid_notification_path"
  | "invalid_identity"
  | "invalid_backup"
  | "invalid_wrap";

export class MessageProtocolError extends Error {
  readonly code: MessageProtocolErrorCode;

  constructor(code: MessageProtocolErrorCode, message: string) {
    super(message);
    this.name = "MessageProtocolError";
    this.code = code;
  }
}

export interface MessageStructuredPayload {
  kind: string;
  subject: string;
  body: string;
  data?: Record<string, unknown>;
  actionUrl?: string;
  sourceRef?: string;
}

export interface PlaintextEnvelopeBody {
  v: 1;
  protection: "plaintext";
  payload: MessageStructuredPayload;
}

export interface EncryptedEnvelopeBody {
  v: 1;
  protection: "e2ee" | "managed";
  suite: string;
  nonce: string;
  ciphertext: string;
}

export type MessageEnvelopeBody = PlaintextEnvelopeBody | EncryptedEnvelopeBody;

export interface MessagePublicIdentityDocument {
  v: 1;
  suite: string;
  agreementPublicKey: string;
  signingPublicKey: string;
  signature: string;
}

export interface MessageIdentityUnsignedDocument {
  v: 1;
  suite: string;
  agreementPublicKey: string;
  signingPublicKey: string;
}

export interface MessageBackupMetadata {
  authSub: string;
  identityFingerprint: string;
  suite: string;
  kdf: typeof MESSAGE_BACKUP_KDF;
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  version: number;
}

export interface MessageWrapFields {
  groupId: string;
  recipientAuthSub: string;
  suite: string;
  recipientFingerprint: string;
  ephemeralPublicKey: string;
  nonce: string;
  wrappedKey: string;
  createdByAuthSub: string;
}

export interface MessagePayloadAadInput {
  protection: "e2ee" | "managed";
  suite: string;
  sourceApp: string;
  groupId?: string;
  rootMessageId?: string;
}

export interface BackupAadInput {
  authSub: string;
  identityFingerprint: string;
  suite: string;
  kdf: typeof MESSAGE_BACKUP_KDF;
  kdfIterations: number;
  salt: string;
}

export interface WrapAadInput {
  suite: string;
  groupId: string;
  recipientAuthSub: string;
  recipientFingerprint: string;
}

export interface MessageSendHashInput {
  sourceApp: string;
  groupId?: string | null;
  rootMessageId?: string | null;
  threadId?: string | null;
  replyToMessageId?: string | null;
  recipients?: readonly string[];
  audienceId?: string | null;
  contentProtection: MessageContentProtection;
  contentEnvelope: string;
  notificationPath?: string | null;
}

export function isMessageContentProtection(value: unknown): value is MessageContentProtection {
  return value === "e2ee" || value === "managed" || value === "plaintext";
}

/** True when the string has no lone UTF-16 surrogates. */
export function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function utf8ByteLength(value: string): number {
  if (!isWellFormedUnicode(value)) return Number.POSITIVE_INFINITY;
  return new TextEncoder().encode(value).byteLength;
}

export function utf8Encode(value: string): Uint8Array<ArrayBuffer> {
  if (!isWellFormedUnicode(value)) {
    throw new MessageProtocolError("invalid_payload", "text contains an invalid Unicode surrogate");
  }
  return new Uint8Array(new TextEncoder().encode(value));
}

export function utf8DecodeStrict(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new MessageProtocolError("invalid_envelope", "envelope is not valid UTF-8");
  }
}

/** Compare strings by their UTF-8 byte representation. */
export function compareUtf8Bytes(left: string, right: string): number {
  const a = utf8Encode(left);
  const b = utf8Encode(right);
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const aByte = a[index] ?? 0;
    const bByte = b[index] ?? 0;
    if (aByte !== bByte) return aByte - bByte;
  }
  return a.length - b.length;
}

export function canonicalStringArray(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareUtf8Bytes);
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const BASE64URL_LOOKUP: Record<string, number> = Object.fromEntries(
  Array.from(BASE64URL_ALPHABET).map((char, index) => [char, index]),
);

function base64UrlDigit(char: string, errorCode: MessageProtocolErrorCode): number {
  const digit = BASE64URL_LOOKUP[char];
  if (digit === undefined) {
    throw new MessageProtocolError(errorCode, "invalid canonical base64url value");
  }
  return digit;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  while (index + 3 <= bytes.length) {
    const first = bytes[index];
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    if (first === undefined || second === undefined || third === undefined) break;
    const value = (first << 16) | (second << 8) | third;
    out += BASE64URL_ALPHABET[(value >> 18) & 63];
    out += BASE64URL_ALPHABET[(value >> 12) & 63];
    out += BASE64URL_ALPHABET[(value >> 6) & 63];
    out += BASE64URL_ALPHABET[value & 63];
    index += 3;
  }
  const remaining = bytes.length - index;
  if (remaining === 1) {
    const first = bytes[index];
    if (first === undefined) return out;
    const value = first << 16;
    out += BASE64URL_ALPHABET[(value >> 18) & 63];
    out += BASE64URL_ALPHABET[(value >> 12) & 63];
  } else if (remaining === 2) {
    const first = bytes[index];
    const second = bytes[index + 1];
    if (first === undefined || second === undefined) return out;
    const value = (first << 16) | (second << 8);
    out += BASE64URL_ALPHABET[(value >> 18) & 63];
    out += BASE64URL_ALPHABET[(value >> 12) & 63];
    out += BASE64URL_ALPHABET[(value >> 6) & 63];
  }
  return out;
}

/**
 * Strict canonical unpadded base64url decoding: rejects padding, whitespace,
 * non-alphabet characters, and non-zero trailing bits.
 */
export function decodeBase64UrlStrict(
  value: string,
  errorCode: MessageProtocolErrorCode = "invalid_envelope",
): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length % 4 === 1 || /[^A-Za-z0-9_-]/.test(value)) {
    throw new MessageProtocolError(errorCode, "invalid canonical base64url value");
  }
  const bytes = new Uint8Array(Math.floor((value.length * 3) / 4));
  let byteIndex = 0;
  let index = 0;
  while (index + 4 <= value.length) {
    const a = base64UrlDigit(value.charAt(index), errorCode);
    const b = base64UrlDigit(value.charAt(index + 1), errorCode);
    const c = base64UrlDigit(value.charAt(index + 2), errorCode);
    const d = base64UrlDigit(value.charAt(index + 3), errorCode);
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[byteIndex++] = (triple >> 16) & 255;
    bytes[byteIndex++] = (triple >> 8) & 255;
    bytes[byteIndex++] = triple & 255;
    index += 4;
  }
  const remaining = value.length - index;
  if (remaining === 2) {
    const a = base64UrlDigit(value.charAt(index), errorCode);
    const b = base64UrlDigit(value.charAt(index + 1), errorCode);
    const triple = (a << 18) | (b << 12);
    bytes[byteIndex++] = (triple >> 16) & 255;
  } else if (remaining === 3) {
    const a = base64UrlDigit(value.charAt(index), errorCode);
    const b = base64UrlDigit(value.charAt(index + 1), errorCode);
    const c = base64UrlDigit(value.charAt(index + 2), errorCode);
    const triple = (a << 18) | (b << 12) | (c << 6);
    bytes[byteIndex++] = (triple >> 16) & 255;
    bytes[byteIndex++] = (triple >> 8) & 255;
  }
  if (encodeBase64Url(bytes) !== value) {
    throw new MessageProtocolError(errorCode, "non-canonical base64url encoding");
  }
  return bytes;
}

function escapeJsonString(value: string): string {
  if (!isWellFormedUnicode(value)) {
    throw new MessageProtocolError("invalid_payload", "text contains an invalid Unicode surrogate");
  }
  let out = '"';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22) out += '\\"';
    else if (code === 0x5c) out += "\\\\";
    else if (code === 0x08) out += "\\b";
    else if (code === 0x0c) out += "\\f";
    else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`;
    else out += value[index];
  }
  return `${out}"`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Validate and serialize an arbitrary JSON value with recursively sorted object keys. */
export function writeCanonicalJsonValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return escapeJsonString(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new MessageProtocolError("invalid_payload", "data must contain only finite numbers");
    }
    if (Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => writeCanonicalJsonValue(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(compareUtf8Bytes);
    return `{${keys
      .map((key) => `${escapeJsonString(key)}:${writeCanonicalJsonValue(value[key])}`)
      .join(",")}}`;
  }
  throw new MessageProtocolError("invalid_payload", "data must contain only JSON values");
}

function assertPlainObject(
  value: unknown,
  allowedKeys: ReadonlySet<string>,
  label: string,
  code: MessageProtocolErrorCode = "invalid_payload",
): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new MessageProtocolError(code, `${label} must be a JSON object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      throw new MessageProtocolError(code, `${label} contains unknown field "${key}"`);
    }
  }
  return value;
}

const PAYLOAD_KEYS = new Set(["kind", "subject", "body", "data", "actionUrl", "sourceRef"]);

export function isValidActionUrl(value: string): boolean {
  if (value.length === 0) return false;
  const bytes = utf8ByteLength(value);
  if (!Number.isFinite(bytes) || bytes > MESSAGE_ACTION_URL_MAX_BYTES) return false;
  if (/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) return false;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (url.hostname === "" || url.username !== "" || url.password !== "") return false;
    return true;
  } catch {
    return false;
  }
}

export function validateMessageStructuredPayload(input: unknown): MessageStructuredPayload {
  const record = assertPlainObject(input, PAYLOAD_KEYS, "payload", "invalid_payload");
  if (typeof record.kind !== "string" || !MESSAGE_KIND_PATTERN.test(record.kind)) {
    throw new MessageProtocolError("invalid_payload", "kind must match the message kind grammar");
  }
  if (typeof record.subject !== "string") {
    throw new MessageProtocolError("invalid_payload", "subject is required");
  }
  const subjectBytes = utf8ByteLength(record.subject);
  if (
    !Number.isFinite(subjectBytes) ||
    subjectBytes < 1 ||
    subjectBytes > MESSAGE_SUBJECT_MAX_BYTES
  ) {
    throw new MessageProtocolError("invalid_payload", "subject must be 1–200 UTF-8 bytes");
  }
  if (typeof record.body !== "string") {
    throw new MessageProtocolError("invalid_payload", "body is required");
  }
  const bodyBytes = utf8ByteLength(record.body);
  if (!Number.isFinite(bodyBytes) || bodyBytes < 1 || bodyBytes > MESSAGE_BODY_MAX_BYTES) {
    throw new MessageProtocolError("invalid_payload", "body must be 1–16,384 UTF-8 bytes");
  }
  let data: Record<string, unknown> | undefined;
  if (Object.hasOwn(record, "data")) {
    if (!isPlainObject(record.data)) {
      throw new MessageProtocolError("invalid_payload", "data must be a JSON object");
    }
    const dataJson = writeCanonicalJsonValue(record.data);
    if (utf8ByteLength(dataJson) > MESSAGE_DATA_MAX_BYTES) {
      throw new MessageProtocolError("payload_too_large", "data is too large");
    }
    data = record.data;
  }
  let actionUrl: string | undefined;
  if (Object.hasOwn(record, "actionUrl")) {
    if (typeof record.actionUrl !== "string" || !isValidActionUrl(record.actionUrl)) {
      throw new MessageProtocolError(
        "invalid_payload",
        "actionUrl must be an absolute http(s) URL of at most 2,048 bytes",
      );
    }
    actionUrl = record.actionUrl;
  }
  let sourceRef: string | undefined;
  if (Object.hasOwn(record, "sourceRef")) {
    if (typeof record.sourceRef !== "string") {
      throw new MessageProtocolError("invalid_payload", "sourceRef must be a string");
    }
    const bytes = utf8ByteLength(record.sourceRef);
    if (!Number.isFinite(bytes) || bytes < 1 || bytes > MESSAGE_SOURCE_REF_MAX_BYTES) {
      throw new MessageProtocolError("invalid_payload", "sourceRef must be 1–128 UTF-8 bytes");
    }
    sourceRef = record.sourceRef;
  }
  const payload: MessageStructuredPayload = {
    kind: record.kind,
    subject: record.subject,
    body: record.body,
    ...(data === undefined ? {} : { data }),
    ...(actionUrl === undefined ? {} : { actionUrl }),
    ...(sourceRef === undefined ? {} : { sourceRef }),
  };
  const canonical = writeCanonicalPayloadJson(payload);
  if (utf8ByteLength(canonical) > MESSAGE_PAYLOAD_MAX_BYTES) {
    throw new MessageProtocolError(
      "payload_too_large",
      "message payload exceeds the 65,536-byte limit",
    );
  }
  return payload;
}

/** Canonical payload JSON in fixed key order with recursively sorted data keys. */
export function writeCanonicalPayloadJson(input: MessageStructuredPayload): string {
  const payload = validateMessageStructuredPayloadShapeOnly(input);
  const parts: string[] = [
    `"kind":${escapeJsonString(payload.kind)}`,
    `"subject":${escapeJsonString(payload.subject)}`,
    `"body":${escapeJsonString(payload.body)}`,
  ];
  if (payload.data !== undefined) {
    parts.push(`"data":${writeCanonicalJsonValue(payload.data)}`);
  }
  if (payload.actionUrl !== undefined) {
    parts.push(`"actionUrl":${escapeJsonString(payload.actionUrl)}`);
  }
  if (payload.sourceRef !== undefined) {
    parts.push(`"sourceRef":${escapeJsonString(payload.sourceRef)}`);
  }
  return `{${parts.join(",")}}`;
}

/** Internal shape check used while the full byte-budget validator runs once. */
function validateMessageStructuredPayloadShapeOnly(input: unknown): MessageStructuredPayload {
  if (!isPlainObject(input)) {
    throw new MessageProtocolError("invalid_payload", "payload must be a JSON object");
  }
  const keys = Object.keys(input);
  const allowed = PAYLOAD_KEYS;
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new MessageProtocolError("invalid_payload", `payload contains unknown field "${key}"`);
    }
  }
  if (typeof input.kind !== "string" || !MESSAGE_KIND_PATTERN.test(input.kind)) {
    throw new MessageProtocolError("invalid_payload", "kind must match the message kind grammar");
  }
  if (typeof input.subject !== "string" || typeof input.body !== "string") {
    throw new MessageProtocolError("invalid_payload", "subject and body are required");
  }
  let data: Record<string, unknown> | undefined;
  if (Object.hasOwn(input, "data")) {
    if (!isPlainObject(input.data)) {
      throw new MessageProtocolError("invalid_payload", "data must be a JSON object");
    }
    data = input.data;
  }
  let actionUrl: string | undefined;
  if (Object.hasOwn(input, "actionUrl")) {
    if (typeof input.actionUrl !== "string") {
      throw new MessageProtocolError("invalid_payload", "actionUrl must be a string");
    }
    actionUrl = input.actionUrl;
  }
  let sourceRef: string | undefined;
  if (Object.hasOwn(input, "sourceRef")) {
    if (typeof input.sourceRef !== "string") {
      throw new MessageProtocolError("invalid_payload", "sourceRef must be a string");
    }
    sourceRef = input.sourceRef;
  }
  return {
    kind: input.kind,
    subject: input.subject,
    body: input.body,
    ...(data === undefined ? {} : { data }),
    ...(actionUrl === undefined ? {} : { actionUrl }),
    ...(sourceRef === undefined ? {} : { sourceRef }),
  };
}

export function encodeContentEnvelope(body: MessageEnvelopeBody): string {
  const canonical = writeCanonicalEnvelopeJson(validateEnvelopeBody(body));
  const bytes = utf8Encode(canonical);
  if (bytes.length > MESSAGE_ENVELOPE_DECODED_MAX_BYTES) {
    throw new MessageProtocolError(
      "envelope_too_large",
      "message envelope exceeds the 131,072-byte limit",
    );
  }
  const encoded = encodeBase64Url(bytes);
  if (encoded.length > MESSAGE_ENVELOPE_ENCODED_MAX_CHARS) {
    throw new MessageProtocolError(
      "envelope_too_large",
      "message envelope exceeds the 174,763-character limit",
    );
  }
  return encoded;
}

export function buildPlaintextEnvelope(input: MessageStructuredPayload): string {
  const payload = validateMessageStructuredPayload(input);
  return encodeContentEnvelope({
    v: 1,
    protection: "plaintext",
    payload,
  });
}

export function buildEncryptedEnvelopeBody(input: {
  protection: "e2ee" | "managed";
  suite: string;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}): EncryptedEnvelopeBody {
  if (input.nonce.length !== MESSAGE_BACKUP_NONCE_BYTES) {
    throw new MessageProtocolError("invalid_envelope", "nonce must be 12 bytes");
  }
  return {
    v: 1,
    protection: input.protection,
    suite: input.suite,
    nonce: encodeBase64Url(input.nonce),
    ciphertext: encodeBase64Url(input.ciphertext),
  };
}

export function writeCanonicalEnvelopeJson(body: MessageEnvelopeBody): string {
  if (body.protection === "plaintext") {
    return `{"v":1,"protection":"plaintext","payload":${writeCanonicalPayloadJson(body.payload)}}`;
  }
  return `{"v":1,"protection":${escapeJsonString(body.protection)},"suite":${escapeJsonString(
    body.suite,
  )},"nonce":${escapeJsonString(body.nonce)},"ciphertext":${escapeJsonString(body.ciphertext)}}`;
}

function validateEnvelopeBody(body: unknown): MessageEnvelopeBody {
  const record = assertPlainObject(
    body,
    isPlainObject(body) && body.protection === "plaintext"
      ? new Set(["v", "protection", "payload"])
      : new Set(["v", "protection", "suite", "nonce", "ciphertext"]),
    "envelope",
    "invalid_envelope",
  );
  if (record.v !== 1) {
    throw new MessageProtocolError("invalid_envelope", "unsupported envelope version");
  }
  if (record.protection === "plaintext") {
    return {
      v: 1,
      protection: "plaintext",
      payload: validateMessageStructuredPayload(record.payload),
    };
  }
  if (record.protection !== "e2ee" && record.protection !== "managed") {
    throw new MessageProtocolError("invalid_envelope", "invalid envelope protection");
  }
  if (typeof record.suite !== "string" || record.suite.length < 1 || record.suite.length > 64) {
    throw new MessageProtocolError("invalid_envelope", "invalid envelope suite");
  }
  if (typeof record.nonce !== "string" || typeof record.ciphertext !== "string") {
    throw new MessageProtocolError("invalid_envelope", "envelope nonce/ciphertext are required");
  }
  const nonce = decodeBase64UrlStrict(record.nonce, "invalid_envelope");
  if (nonce.length !== MESSAGE_BACKUP_NONCE_BYTES) {
    throw new MessageProtocolError("invalid_envelope", "envelope nonce must be 12 bytes");
  }
  decodeBase64UrlStrict(record.ciphertext, "invalid_envelope");
  return {
    v: 1,
    protection: record.protection,
    suite: record.suite,
    nonce: record.nonce,
    ciphertext: record.ciphertext,
  };
}

/** Decode and strictly validate an outer canonical envelope wire string. */
export function decodeContentEnvelope(envelope: string): {
  body: MessageEnvelopeBody;
  encodedBytes: number;
  decodedBytes: number;
} {
  if (typeof envelope !== "string" || envelope.length < 1) {
    throw new MessageProtocolError("envelope_too_large", "message envelope is required");
  }
  if (envelope.length > MESSAGE_ENVELOPE_ENCODED_MAX_CHARS) {
    throw new MessageProtocolError(
      "envelope_too_large",
      "message envelope exceeds the 174,763-character limit",
    );
  }
  const bytes = decodeBase64UrlStrict(envelope, "invalid_envelope");
  if (bytes.length > MESSAGE_ENVELOPE_DECODED_MAX_BYTES) {
    throw new MessageProtocolError(
      "envelope_too_large",
      "message envelope exceeds the 131,072-byte limit",
    );
  }
  const text = utf8DecodeStrict(bytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MessageProtocolError("invalid_envelope", "envelope JSON is invalid");
  }
  const body = validateEnvelopeBody(parsed);
  if (writeCanonicalEnvelopeJson(body) !== text) {
    throw new MessageProtocolError("invalid_envelope", "envelope JSON is not canonical");
  }
  return { body, encodedBytes: envelope.length, decodedBytes: bytes.length };
}

export function validateNotificationPath(value: unknown): string {
  if (typeof value !== "string") {
    throw new MessageProtocolError(
      "invalid_notification_path",
      "notificationPath must be a string",
    );
  }
  if (
    value.length < 1 ||
    utf8ByteLength(value) > MESSAGE_NOTIFICATION_PATH_MAX_BYTES ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    /[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) ||
    !isWellFormedUnicode(value)
  ) {
    throw new MessageProtocolError(
      "invalid_notification_path",
      "notificationPath must be a relative path without query, fragment, controls, or a host",
    );
  }
  return value;
}

export function writeCanonicalAadJson(input: MessagePayloadAadInput): string {
  if (input.protection !== "e2ee" && input.protection !== "managed") {
    throw new MessageProtocolError("invalid_envelope", "AAD protection must be encrypted");
  }
  return `{"v":1,"protection":${escapeJsonString(input.protection)},"suite":${escapeJsonString(
    input.suite,
  )},"sourceApp":${escapeJsonString(input.sourceApp)},"groupId":${escapeJsonString(
    input.groupId ?? "",
  )},"rootMessageId":${escapeJsonString(input.rootMessageId ?? "")}}`;
}

export function encodePayloadAad(input: MessagePayloadAadInput): Uint8Array<ArrayBuffer> {
  return utf8Encode(writeCanonicalAadJson(input));
}

export function writeIdentityUnsignedJson(
  document: Pick<
    MessageIdentityUnsignedDocument,
    "suite" | "agreementPublicKey" | "signingPublicKey"
  >,
): string {
  return `{"v":1,"suite":${escapeJsonString(document.suite)},"agreementPublicKey":${escapeJsonString(
    document.agreementPublicKey,
  )},"signingPublicKey":${escapeJsonString(document.signingPublicKey)}}`;
}

export function writePublicIdentityJson(document: MessagePublicIdentityDocument): string {
  return `{"v":1,"suite":${escapeJsonString(document.suite)},"agreementPublicKey":${escapeJsonString(
    document.agreementPublicKey,
  )},"signingPublicKey":${escapeJsonString(document.signingPublicKey)},"signature":${escapeJsonString(
    document.signature,
  )}}`;
}

export function validatePublicIdentityDocument(input: unknown): MessagePublicIdentityDocument {
  const record = assertPlainObject(
    input,
    new Set(["v", "suite", "agreementPublicKey", "signingPublicKey", "signature"]),
    "identity",
    "invalid_identity",
  );
  if (record.v !== 1) {
    throw new MessageProtocolError("invalid_identity", "unsupported identity version");
  }
  if (typeof record.suite !== "string" || record.suite !== MESSAGE_E2EE_SUITE) {
    throw new MessageProtocolError("invalid_identity", "unsupported identity suite");
  }
  const readKey = (field: "agreementPublicKey" | "signingPublicKey"): string => {
    const value = record[field];
    if (typeof value !== "string") {
      throw new MessageProtocolError("invalid_identity", `${field} is required`);
    }
    const bytes = decodeBase64UrlStrict(value, "invalid_identity");
    if (bytes.length !== MESSAGE_IDENTITY_KEY_BYTES) {
      throw new MessageProtocolError("invalid_identity", `${field} must be 32 bytes`);
    }
    return value;
  };
  const agreementPublicKey = readKey("agreementPublicKey");
  const signingPublicKey = readKey("signingPublicKey");
  if (typeof record.signature !== "string") {
    throw new MessageProtocolError("invalid_identity", "signature is required");
  }
  const signature = decodeBase64UrlStrict(record.signature, "invalid_identity");
  if (signature.length !== MESSAGE_IDENTITY_SIGNATURE_BYTES) {
    throw new MessageProtocolError("invalid_identity", "signature must be 64 bytes");
  }
  const document: MessagePublicIdentityDocument = {
    v: 1,
    suite: record.suite,
    agreementPublicKey,
    signingPublicKey,
    signature: record.signature,
  };
  if (utf8ByteLength(writePublicIdentityJson(document)) > MESSAGE_IDENTITY_MAX_BYTES) {
    throw new MessageProtocolError("invalid_identity", "identity document is too large");
  }
  return document;
}

export function writeBackupAadJson(input: BackupAadInput): string {
  return `{"v":1,"purpose":"backup","authSub":${escapeJsonString(
    input.authSub,
  )},"identityFingerprint":${escapeJsonString(input.identityFingerprint)},"suite":${escapeJsonString(
    input.suite,
  )},"kdf":${escapeJsonString(input.kdf)},"kdfIterations":${input.kdfIterations},"salt":${escapeJsonString(
    input.salt,
  )}}`;
}

export function validateBackupMetadata(input: unknown): MessageBackupMetadata {
  const record = assertPlainObject(
    input,
    new Set([
      "authSub",
      "identityFingerprint",
      "suite",
      "kdf",
      "kdfIterations",
      "salt",
      "nonce",
      "ciphertext",
      "version",
    ]),
    "backup",
    "invalid_backup",
  );
  if (
    typeof record.authSub !== "string" ||
    !MESSAGE_VISIBLE_REF_PATTERN.test(record.authSub) ||
    utf8ByteLength(record.authSub) > 128
  ) {
    throw new MessageProtocolError("invalid_backup", "invalid backup auth subject");
  }
  if (
    typeof record.identityFingerprint !== "string" ||
    !MESSAGE_FINGERPRINT_PATTERN.test(record.identityFingerprint)
  ) {
    throw new MessageProtocolError("invalid_backup", "invalid backup identity fingerprint");
  }
  if (record.suite !== MESSAGE_E2EE_SUITE) {
    throw new MessageProtocolError("invalid_backup", "invalid backup suite");
  }
  if (record.kdf !== MESSAGE_BACKUP_KDF) {
    throw new MessageProtocolError("invalid_backup", "invalid backup KDF");
  }
  if (
    typeof record.kdfIterations !== "number" ||
    !Number.isInteger(record.kdfIterations) ||
    record.kdfIterations < MESSAGE_BACKUP_ITERATIONS_MIN ||
    record.kdfIterations > MESSAGE_BACKUP_ITERATIONS_MAX
  ) {
    throw new MessageProtocolError("invalid_backup", "invalid backup iterations");
  }
  if (typeof record.salt !== "string") {
    throw new MessageProtocolError("invalid_backup", "backup salt is required");
  }
  const salt = decodeBase64UrlStrict(record.salt, "invalid_backup");
  if (salt.length < MESSAGE_BACKUP_SALT_MIN_BYTES || salt.length > MESSAGE_BACKUP_SALT_MAX_BYTES) {
    throw new MessageProtocolError("invalid_backup", "backup salt must be 16–32 bytes");
  }
  if (typeof record.nonce !== "string") {
    throw new MessageProtocolError("invalid_backup", "backup nonce is required");
  }
  const nonce = decodeBase64UrlStrict(record.nonce, "invalid_backup");
  if (nonce.length !== MESSAGE_BACKUP_NONCE_BYTES) {
    throw new MessageProtocolError("invalid_backup", "backup nonce must be 12 bytes");
  }
  if (typeof record.ciphertext !== "string") {
    throw new MessageProtocolError("invalid_backup", "backup ciphertext is required");
  }
  if (record.ciphertext.length > MESSAGE_BACKUP_CIPHERTEXT_MAX_CHARS) {
    throw new MessageProtocolError("invalid_backup", "backup ciphertext is too large");
  }
  const ciphertext = decodeBase64UrlStrict(record.ciphertext, "invalid_backup");
  if (ciphertext.length < 1 || ciphertext.length > MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES) {
    throw new MessageProtocolError("invalid_backup", "backup ciphertext is too large");
  }
  if (
    typeof record.version !== "number" ||
    !Number.isSafeInteger(record.version) ||
    record.version < 1
  ) {
    throw new MessageProtocolError("invalid_backup", "backup version must be positive");
  }
  return {
    authSub: record.authSub,
    identityFingerprint: record.identityFingerprint,
    suite: record.suite,
    kdf: record.kdf,
    kdfIterations: record.kdfIterations,
    salt: record.salt,
    nonce: record.nonce,
    ciphertext: record.ciphertext,
    version: record.version,
  };
}

export function writeWrapAadJson(input: WrapAadInput): string {
  return `{"v":1,"purpose":"wrap","suite":${escapeJsonString(input.suite)},"groupId":${escapeJsonString(
    input.groupId,
  )},"recipientAuthSub":${escapeJsonString(input.recipientAuthSub)},"recipientFingerprint":${escapeJsonString(
    input.recipientFingerprint,
  )}}`;
}

export function validateWrapFields(input: unknown): MessageWrapFields {
  const record = assertPlainObject(
    input,
    new Set([
      "groupId",
      "recipientAuthSub",
      "suite",
      "recipientFingerprint",
      "ephemeralPublicKey",
      "nonce",
      "wrappedKey",
      "createdByAuthSub",
    ]),
    "wrap",
    "invalid_wrap",
  );
  const readVisibleRef = (field: "groupId" | "recipientAuthSub" | "createdByAuthSub"): string => {
    const value = record[field];
    if (
      typeof value !== "string" ||
      !MESSAGE_VISIBLE_REF_PATTERN.test(value) ||
      utf8ByteLength(value) > 128
    ) {
      throw new MessageProtocolError("invalid_wrap", `invalid wrap ${field}`);
    }
    return value;
  };
  const groupId = readVisibleRef("groupId");
  const recipientAuthSub = readVisibleRef("recipientAuthSub");
  const createdByAuthSub = readVisibleRef("createdByAuthSub");
  if (record.suite !== MESSAGE_E2EE_SUITE) {
    throw new MessageProtocolError("invalid_wrap", "invalid wrap suite");
  }
  if (
    typeof record.recipientFingerprint !== "string" ||
    !MESSAGE_FINGERPRINT_PATTERN.test(record.recipientFingerprint)
  ) {
    throw new MessageProtocolError("invalid_wrap", "invalid wrap fingerprint");
  }
  if (typeof record.ephemeralPublicKey !== "string") {
    throw new MessageProtocolError("invalid_wrap", "wrap ephemeral key is required");
  }
  const ephemeral = decodeBase64UrlStrict(record.ephemeralPublicKey, "invalid_wrap");
  if (ephemeral.length !== MESSAGE_WRAP_EPHEMERAL_KEY_BYTES) {
    throw new MessageProtocolError("invalid_wrap", "wrap ephemeral key must be 32 bytes");
  }
  if (typeof record.nonce !== "string") {
    throw new MessageProtocolError("invalid_wrap", "wrap nonce is required");
  }
  if (decodeBase64UrlStrict(record.nonce, "invalid_wrap").length !== MESSAGE_WRAP_NONCE_BYTES) {
    throw new MessageProtocolError("invalid_wrap", "wrap nonce must be 12 bytes");
  }
  if (typeof record.wrappedKey !== "string") {
    throw new MessageProtocolError("invalid_wrap", "wrap key is required");
  }
  if (decodeBase64UrlStrict(record.wrappedKey, "invalid_wrap").length !== MESSAGE_WRAP_KEY_BYTES) {
    throw new MessageProtocolError("invalid_wrap", "wrapped key must be 48 bytes");
  }
  return {
    groupId,
    recipientAuthSub,
    suite: record.suite,
    recipientFingerprint: record.recipientFingerprint,
    ephemeralPublicKey: record.ephemeralPublicKey,
    nonce: record.nonce,
    wrappedKey: record.wrappedKey,
    createdByAuthSub,
  };
}

export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === "string" ? utf8Encode(input) : new Uint8Array(input);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function writeMessageSendHashInput(
  input: MessageSendHashInput,
  envelopeSha256: string,
): string {
  if (!MESSAGE_FINGERPRINT_PATTERN.test(envelopeSha256)) {
    throw new MessageProtocolError("invalid_payload", "invalid envelope digest");
  }
  if (!isMessageContentProtection(input.contentProtection)) {
    throw new MessageProtocolError("invalid_payload", "invalid content protection");
  }
  const notificationPath =
    input.notificationPath === undefined || input.notificationPath === null
      ? null
      : validateNotificationPath(input.notificationPath);
  const recipients = input.recipients === undefined ? null : canonicalStringArray(input.recipients);
  return `{"sourceApp":${escapeJsonString(input.sourceApp)},"groupId":${
    input.groupId == null ? "null" : escapeJsonString(input.groupId)
  },"rootMessageId":${
    input.rootMessageId == null ? "null" : escapeJsonString(input.rootMessageId)
  },"threadId":${
    input.threadId == null ? "null" : escapeJsonString(input.threadId)
  },"replyToMessageId":${
    input.replyToMessageId == null ? "null" : escapeJsonString(input.replyToMessageId)
  },"recipients":${recipients === null ? "null" : writeCanonicalJsonValue(recipients)},"audienceId":${
    input.audienceId == null ? "null" : escapeJsonString(input.audienceId)
  },"contentProtection":${escapeJsonString(input.contentProtection)},"envelopeSha256":${escapeJsonString(
    envelopeSha256,
  )},"notificationPath":${
    notificationPath === null ? "null" : escapeJsonString(notificationPath)
  }}`;
}

export async function messageSendRequestHash(input: MessageSendHashInput): Promise<string> {
  const envelopeSha256 = await sha256Hex(input.contentEnvelope);
  return sha256Hex(writeMessageSendHashInput(input, envelopeSha256));
}
