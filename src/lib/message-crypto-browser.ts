/**
 * Browser-only E2EE cryptography (X25519 + Ed25519 + HKDF-SHA-256 +
 * AES-256-GCM) and IndexedDB private-key storage. This module never sends
 * plaintext, private keys, group keys, or recovery codes anywhere.
 */
import {
  MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES,
  MESSAGE_BACKUP_ITERATIONS_DEFAULT,
  MESSAGE_BACKUP_ITERATIONS_MAX,
  MESSAGE_BACKUP_ITERATIONS_MIN,
  MESSAGE_BACKUP_KDF,
  MESSAGE_BACKUP_NONCE_BYTES,
  MESSAGE_BACKUP_SALT_MAX_BYTES,
  MESSAGE_BACKUP_SALT_MIN_BYTES,
  MESSAGE_B64URL_KEY_32_CHARS,
  MESSAGE_B64URL_NONCE_12_CHARS,
  MESSAGE_B64URL_SIGNATURE_64_CHARS,
  MESSAGE_B64URL_WRAP_48_CHARS,
  MESSAGE_E2EE_SUITE,
  MESSAGE_FINGERPRINT_PATTERN,
  MESSAGE_GROUP_KEY_BYTES,
  MESSAGE_IDENTITY_KEY_BYTES,
  MESSAGE_IDENTITY_MAX_BYTES,
  MESSAGE_IDENTITY_SIGNATURE_BYTES,
  MESSAGE_WRAP_EPHEMERAL_KEY_BYTES,
  MESSAGE_WRAP_KEY_BYTES,
  MESSAGE_WRAP_NONCE_BYTES,
  MessageProtocolError,
  buildEncryptedEnvelopeBody,
  bytesToHex,
  decodeBase64UrlStrict,
  decodeContentEnvelope,
  encodeBase64Url,
  encodeContentEnvelope,
  encodePayloadAad,
  sha256Hex,
  utf8DecodeStrict,
  utf8Encode,
  validateBackupMetadata,
  validateMessageStructuredPayload,
  validateNotificationPath,
  validatePublicIdentityDocument,
  validateWrapFields,
  writeBackupAadJson,
  writeCanonicalPayloadJson,
  writeIdentityUnsignedJson,
  writePublicIdentityJson,
  writeWrapAadJson,
  type BackupAadInput,
  type MessageBackupMetadata,
  type MessageIdentityUnsignedDocument,
  type MessagePublicIdentityDocument,
  type MessageStructuredPayload,
  type MessageWrapFields,
} from "./message-crypto-protocol";

export interface BrowserCryptoOptions {
  crypto?: Crypto;
}

function resolveCrypto(options: BrowserCryptoOptions = {}): Crypto {
  const cryptoImpl = options.crypto ?? globalThis.crypto;
  if (!cryptoImpl || !cryptoImpl.subtle) {
    throw new Error("WebCrypto is unavailable in this browser");
  }
  return cryptoImpl;
}

export function randomBytes(length: number, options: BrowserCryptoOptions = {}): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  resolveCrypto(options).getRandomValues(bytes);
  return bytes;
}

export class BrowserCryptoSupportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BrowserCryptoSupportError";
  }
}

let cachedSupport: Promise<boolean> | null = null;

/** Fail-closed support check for the approved P2-A WebCrypto suite. */
export async function detectE2eeSupport(options: BrowserCryptoOptions = {}): Promise<boolean> {
  if (!options.crypto && cachedSupport) return cachedSupport;
  const check = (async () => {
    try {
      const cryptoImpl = resolveCrypto(options);
      const agreement = await cryptoImpl.subtle.generateKey(
        { name: "X25519" },
        true,
        ["deriveBits"],
      );
      const signing = await cryptoImpl.subtle.generateKey(
        { name: "Ed25519" },
        true,
        ["sign", "verify"],
      );
      const probe = new Uint8Array([1, 2, 3]);
      const signature = await cryptoImpl.subtle.sign("Ed25519", signing.privateKey, probe);
      const verified = await cryptoImpl.subtle.verify(
        "Ed25519",
        signing.publicKey,
        signature,
        probe,
      );
      const other = await cryptoImpl.subtle.generateKey(
        { name: "X25519" },
        true,
        ["deriveBits"],
      );
      const shared = await cryptoImpl.subtle.deriveBits(
        { name: "X25519", public: other.publicKey },
        agreement.privateKey,
        256,
      );
      return verified && shared.byteLength === 32;
    } catch {
      return false;
    }
  })();
  if (!options.crypto) cachedSupport = check;
  return check;
}

export async function assertE2eeSupport(options: BrowserCryptoOptions = {}): Promise<void> {
  if (!(await detectE2eeSupport(options))) {
    throw new BrowserCryptoSupportError(
      "This browser does not support the encryption suite required for end-to-end encryption.",
    );
  }
}

export interface BrowserPrivateIdentity {
  v: 1;
  suite: typeof MESSAGE_E2EE_SUITE;
  agreementPrivateKey: string;
  agreementPublicKey: string;
  signingPrivateKey: string;
  signingPublicKey: string;
}

export interface GeneratedBrowserIdentity {
  privateIdentity: BrowserPrivateIdentity;
  publicDocument: MessagePublicIdentityDocument;
  publicIdentityJson: string;
  fingerprint: string;
}

export function serializePrivateIdentity(privateIdentity: BrowserPrivateIdentity): string {
  return `{"v":1,"suite":"${privateIdentity.suite}","agreementPrivateKey":"${privateIdentity.agreementPrivateKey}","agreementPublicKey":"${privateIdentity.agreementPublicKey}","signingPrivateKey":"${privateIdentity.signingPrivateKey}","signingPublicKey":"${privateIdentity.signingPublicKey}"}`;
}

export function parsePrivateIdentity(raw: string): BrowserPrivateIdentity {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MessageProtocolError("invalid_backup", "private identity is not valid JSON");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 6
  ) {
    throw new MessageProtocolError("invalid_backup", "private identity shape is invalid");
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== 1 || record.suite !== MESSAGE_E2EE_SUITE) {
    throw new MessageProtocolError("invalid_backup", "unsupported private identity");
  }
  for (const key of ["agreementPrivateKey", "signingPrivateKey"]) {
    if (typeof record[key] !== "string") {
      throw new MessageProtocolError("invalid_backup", "private identity is missing key material");
    }
    decodeBase64UrlStrict(record[key], "invalid_backup");
  }
  for (const key of ["agreementPublicKey", "signingPublicKey"]) {
    if (typeof record[key] !== "string") {
      throw new MessageProtocolError("invalid_backup", "private identity is missing public keys");
    }
    const bytes = decodeBase64UrlStrict(record[key], "invalid_backup");
    if (bytes.length !== MESSAGE_IDENTITY_KEY_BYTES) {
      throw new MessageProtocolError("invalid_backup", "private identity public key is invalid");
    }
  }
  return {
    v: 1,
    suite: MESSAGE_E2EE_SUITE,
    agreementPrivateKey: record.agreementPrivateKey as string,
    agreementPublicKey: record.agreementPublicKey as string,
    signingPrivateKey: record.signingPrivateKey as string,
    signingPublicKey: record.signingPublicKey as string,
  };
}

export async function computeIdentityFingerprint(
  unsigned: Pick<MessageIdentityUnsignedDocument, "suite" | "agreementPublicKey" | "signingPublicKey">,
): Promise<string> {
  return sha256Hex(writeIdentityUnsignedJson(unsigned));
}

/** Generate one long-lived X25519 + Ed25519 identity and its self-signed document. */
export async function createBrowserIdentity(
  options: BrowserCryptoOptions = {},
): Promise<GeneratedBrowserIdentity> {
  const cryptoImpl = resolveCrypto(options);
  await assertE2eeSupport(options);
  const agreement = await cryptoImpl.subtle.generateKey(
    { name: "X25519" },
    true,
    ["deriveBits"],
  );
  const signing = await cryptoImpl.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  );
  const agreementPublicKey = encodeBase64Url(
    new Uint8Array(await cryptoImpl.subtle.exportKey("raw", agreement.publicKey)),
  );
  const signingPublicKey = encodeBase64Url(
    new Uint8Array(await cryptoImpl.subtle.exportKey("raw", signing.publicKey)),
  );
  const agreementPrivateKey = encodeBase64Url(
    new Uint8Array(await cryptoImpl.subtle.exportKey("pkcs8", agreement.privateKey)),
  );
  const signingPrivateKey = encodeBase64Url(
    new Uint8Array(await cryptoImpl.subtle.exportKey("pkcs8", signing.privateKey)),
  );
  const unsigned: MessageIdentityUnsignedDocument = {
    v: 1,
    suite: MESSAGE_E2EE_SUITE,
    agreementPublicKey,
    signingPublicKey,
  };
  const unsignedJson = writeIdentityUnsignedJson(unsigned);
  const signature = new Uint8Array(
    await cryptoImpl.subtle.sign("Ed25519", signing.privateKey, utf8Encode(unsignedJson)),
  );
  if (signature.length !== MESSAGE_IDENTITY_SIGNATURE_BYTES) {
    throw new Error("unexpected identity signature length");
  }
  const publicDocument: MessagePublicIdentityDocument = {
    v: 1,
    suite: MESSAGE_E2EE_SUITE,
    agreementPublicKey,
    signingPublicKey,
    signature: encodeBase64Url(signature),
  };
  const publicIdentityJson = writePublicIdentityJson(publicDocument);
  if (utf8Encode(publicIdentityJson).length > MESSAGE_IDENTITY_MAX_BYTES) {
    throw new Error("identity document exceeds the size limit");
  }
  const fingerprint = await computeIdentityFingerprint(unsigned);
  return {
    privateIdentity: {
      v: 1,
      suite: MESSAGE_E2EE_SUITE,
      agreementPrivateKey,
      agreementPublicKey,
      signingPrivateKey,
      signingPublicKey,
    },
    publicDocument,
    publicIdentityJson,
    fingerprint,
  };
}

export interface VerifiedPublicIdentity {
  ok: true;
  document: MessagePublicIdentityDocument;
  fingerprint: string;
  canonicalJson: string;
}

/**
 * Verify the self-signature, canonical shape, and fingerprint of a public
 * identity document. Any mismatch fails closed.
 */
export async function verifyPublicIdentityDocument(
  input: unknown,
  options: BrowserCryptoOptions = {},
): Promise<VerifiedPublicIdentity> {
  const cryptoImpl = resolveCrypto(options);
  const document = validatePublicIdentityDocument(input);
  const unsignedJson = writeIdentityUnsignedJson(document);
  const signature = decodeBase64UrlStrict(document.signature, "invalid_identity");
  const signingKey = await cryptoImpl.subtle.importKey(
    "raw",
    decodeBase64UrlStrict(document.signingPublicKey, "invalid_identity"),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const verified = await cryptoImpl.subtle.verify(
    "Ed25519",
    signingKey,
    signature,
    utf8Encode(unsignedJson),
  );
  if (!verified) {
    throw new MessageProtocolError("invalid_identity", "identity signature verification failed");
  }
  const canonicalJson = writePublicIdentityJson(document);
  const fingerprint = await computeIdentityFingerprint(document);
  return { ok: true, document, fingerprint, canonicalJson };
}

/** Verify a public identity string, its fingerprint, and its self-signature. */
export async function verifyPublicIdentityJson(
  publicIdentityJson: string,
  expectedFingerprint?: string,
  options: BrowserCryptoOptions = {},
): Promise<VerifiedPublicIdentity> {
  if (utf8Encode(publicIdentityJson).length > MESSAGE_IDENTITY_MAX_BYTES) {
    throw new MessageProtocolError("invalid_identity", "identity document is too large");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(publicIdentityJson);
  } catch {
    throw new MessageProtocolError("invalid_identity", "identity document is not valid JSON");
  }
  const verified = await verifyPublicIdentityDocument(parsed, options);
  if (verified.canonicalJson !== publicIdentityJson) {
    throw new MessageProtocolError("invalid_identity", "identity document is not canonical");
  }
  if (expectedFingerprint !== undefined) {
    if (!MESSAGE_FINGERPRINT_PATTERN.test(expectedFingerprint)) {
      throw new MessageProtocolError("invalid_identity", "invalid expected fingerprint");
    }
    if (verified.fingerprint !== expectedFingerprint) {
      throw new MessageProtocolError("invalid_identity", "identity fingerprint mismatch");
    }
  }
  return verified;
}

const RECOVERY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const RECOVERY_CODE_LENGTH = 26;

/** Generate a 128-bit recovery code in Crockford base32, grouped for transcription. */
export function generateRecoveryCode(options: BrowserCryptoOptions = {}): string {
  const bytes = randomBytes(16, options);
  let bits = 0;
  let value = 0;
  let encoded = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += RECOVERY_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) {
    encoded += RECOVERY_ALPHABET[(value << (5 - bits)) & 31];
  }
  return encoded
    .slice(0, RECOVERY_CODE_LENGTH)
    .match(/.{1,5}/g)!
    .join("-");
}

export function normalizeRecoveryCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

export function isValidRecoveryCode(input: string): boolean {
  const normalized = normalizeRecoveryCode(input);
  return (
    normalized.length === RECOVERY_CODE_LENGTH &&
    [...normalized].every((char) => RECOVERY_ALPHABET.includes(char))
  );
}

async function deriveBackupKey(
  recoveryCode: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  cryptoImpl: Crypto,
): Promise<CryptoKey> {
  if (!isValidRecoveryCode(recoveryCode)) {
    throw new MessageProtocolError("invalid_backup", "invalid recovery code format");
  }
  const baseKey = await cryptoImpl.subtle.importKey(
    "raw",
    utf8Encode(normalizeRecoveryCode(recoveryCode)),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return cryptoImpl.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export interface EncryptedBackupInput {
  authSub: string;
  recoveryCode: string;
  identity: GeneratedBrowserIdentity;
  iterations?: number;
  salt?: Uint8Array<ArrayBuffer>;
  nonce?: Uint8Array<ArrayBuffer>;
}

export interface EncryptedBackupResult {
  metadata: Omit<MessageBackupMetadata, "version">;
}

/** Encrypt the canonical private identity into the app-stored backup record. */
export async function createEncryptedBackup(
  input: EncryptedBackupInput,
  options: BrowserCryptoOptions = {},
): Promise<EncryptedBackupResult> {
  const cryptoImpl = resolveCrypto(options);
  const iterations = input.iterations ?? MESSAGE_BACKUP_ITERATIONS_DEFAULT;
  if (
    !Number.isInteger(iterations) ||
    iterations < MESSAGE_BACKUP_ITERATIONS_MIN ||
    iterations > MESSAGE_BACKUP_ITERATIONS_MAX
  ) {
    throw new MessageProtocolError("invalid_backup", "invalid backup iteration count");
  }
  const salt =
    input.salt ??
    randomBytes(MESSAGE_BACKUP_SALT_MIN_BYTES, options);
  if (
    salt.length < MESSAGE_BACKUP_SALT_MIN_BYTES ||
    salt.length > MESSAGE_BACKUP_SALT_MAX_BYTES
  ) {
    throw new MessageProtocolError("invalid_backup", "backup salt must be 16–32 bytes");
  }
  const nonce = input.nonce ?? randomBytes(MESSAGE_BACKUP_NONCE_BYTES, options);
  if (nonce.length !== MESSAGE_BACKUP_NONCE_BYTES) {
    throw new MessageProtocolError("invalid_backup", "backup nonce must be 12 bytes");
  }
  const saltEncoded = encodeBase64Url(salt);
  const nonceEncoded = encodeBase64Url(nonce);
  const aadInput: BackupAadInput = {
    authSub: input.authSub,
    identityFingerprint: input.identity.fingerprint,
    suite: MESSAGE_E2EE_SUITE,
    kdf: MESSAGE_BACKUP_KDF,
    kdfIterations: iterations,
    salt: saltEncoded,
  };
  const key = await deriveBackupKey(input.recoveryCode, salt, iterations, cryptoImpl);
  const plaintext = utf8Encode(serializePrivateIdentity(input.identity.privateIdentity));
  const ciphertext = new Uint8Array(
    await cryptoImpl.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: utf8Encode(writeBackupAadJson(aadInput)),
        tagLength: 128,
      },
      key,
      plaintext,
    ),
  );
  if (ciphertext.length > MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES) {
    throw new MessageProtocolError("invalid_backup", "backup ciphertext is too large");
  }
  return {
    metadata: {
      authSub: input.authSub,
      identityFingerprint: input.identity.fingerprint,
      suite: MESSAGE_E2EE_SUITE,
      kdf: MESSAGE_BACKUP_KDF,
      kdfIterations: iterations,
      salt: saltEncoded,
      nonce: nonceEncoded,
      ciphertext: encodeBase64Url(ciphertext),
    },
  };
}

export interface RestoreIdentityInput {
  authSub: string;
  backup: Omit<MessageBackupMetadata, "version"> & { version?: number };
  recoveryCode: string;
  expectedPublicIdentityJson: string;
  expectedFingerprint?: string;
}

export interface RestoredBrowserIdentity {
  privateIdentity: BrowserPrivateIdentity;
  publicDocument: MessagePublicIdentityDocument;
  publicIdentityJson: string;
  fingerprint: string;
}

/**
 * Decrypt a backup and verify that the recovered private identity matches the
 * registered public identity document and fingerprint before returning it.
 */
export async function restoreIdentityFromBackup(
  input: RestoreIdentityInput,
  options: BrowserCryptoOptions = {},
): Promise<RestoredBrowserIdentity> {
  const cryptoImpl = resolveCrypto(options);
  const metadata = validateBackupMetadata({
    ...input.backup,
    version: input.backup.version ?? 1,
  });
  if (metadata.authSub !== input.authSub) {
    throw new MessageProtocolError("invalid_backup", "backup auth subject mismatch");
  }
  if (!isValidRecoveryCode(input.recoveryCode)) {
    throw new MessageProtocolError("invalid_backup", "invalid recovery code");
  }
  const salt = decodeBase64UrlStrict(metadata.salt, "invalid_backup");
  const nonce = decodeBase64UrlStrict(metadata.nonce, "invalid_backup");
  const ciphertext = decodeBase64UrlStrict(metadata.ciphertext, "invalid_backup");
  const key = await deriveBackupKey(
    input.recoveryCode,
    salt,
    metadata.kdfIterations,
    cryptoImpl,
  );
  let plaintext: ArrayBuffer;
  try {
    plaintext = await cryptoImpl.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: utf8Encode(
          writeBackupAadJson({
            authSub: metadata.authSub,
            identityFingerprint: metadata.identityFingerprint,
            suite: metadata.suite,
            kdf: metadata.kdf,
            kdfIterations: metadata.kdfIterations,
            salt: metadata.salt,
          }),
        ),
        tagLength: 128,
      },
      key,
      ciphertext,
    );
  } catch {
    throw new MessageProtocolError(
      "invalid_backup",
      "recovery code or backup metadata is incorrect",
    );
  }
  const privateIdentity = parsePrivateIdentity(
    utf8DecodeStrict(new Uint8Array(plaintext)),
  );
  const restored = await reconstructPublicIdentity(privateIdentity, options);
  const registered = await verifyPublicIdentityJson(
    input.expectedPublicIdentityJson,
    input.expectedFingerprint ?? metadata.identityFingerprint,
    options,
  );
  if (
    registered.fingerprint !== metadata.identityFingerprint ||
    restored.publicIdentityJson !== registered.canonicalJson ||
    restored.fingerprint !== registered.fingerprint
  ) {
    throw new MessageProtocolError(
      "invalid_backup",
      "recovered identity does not match the registered identity document",
    );
  }
  return restored;
}

/** Rebuild and self-verify the public identity from serialized private keys. */
export async function reconstructPublicIdentity(
  privateIdentity: BrowserPrivateIdentity,
  options: BrowserCryptoOptions = {},
): Promise<RestoredBrowserIdentity> {
  const cryptoImpl = resolveCrypto(options);
  const signingPrivateKey = await cryptoImpl.subtle.importKey(
    "pkcs8",
    decodeBase64UrlStrict(privateIdentity.signingPrivateKey, "invalid_backup"),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
  // Importing confirms the PKCS8 key is structurally valid for the suite.
  await cryptoImpl.subtle.importKey(
    "pkcs8",
    decodeBase64UrlStrict(privateIdentity.agreementPrivateKey, "invalid_backup"),
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
  const unsigned: MessageIdentityUnsignedDocument = {
    v: 1,
    suite: MESSAGE_E2EE_SUITE,
    agreementPublicKey: privateIdentity.agreementPublicKey,
    signingPublicKey: privateIdentity.signingPublicKey,
  };
  const unsignedJson = writeIdentityUnsignedJson(unsigned);
  const signature = new Uint8Array(
    await cryptoImpl.subtle.sign("Ed25519", signingPrivateKey, utf8Encode(unsignedJson)),
  );
  const publicDocument: MessagePublicIdentityDocument = {
    v: 1,
    suite: MESSAGE_E2EE_SUITE,
    agreementPublicKey: privateIdentity.agreementPublicKey,
    signingPublicKey: privateIdentity.signingPublicKey,
    signature: encodeBase64Url(signature),
  };
  await verifyPublicIdentityDocument(publicDocument, options);
  const fingerprint = await computeIdentityFingerprint(unsigned);
  return {
    privateIdentity,
    publicDocument,
    publicIdentityJson: writePublicIdentityJson(publicDocument),
    fingerprint,
  };
}

async function importAgreementPublicKey(
  encoded: string,
  cryptoImpl: Crypto,
): Promise<CryptoKey> {
  const bytes = decodeBase64UrlStrict(encoded, "invalid_identity");
  if (bytes.length !== MESSAGE_IDENTITY_KEY_BYTES) {
    throw new MessageProtocolError("invalid_identity", "invalid X25519 public key");
  }
  return cryptoImpl.subtle.importKey("raw", bytes, { name: "X25519" }, false, []);
}

async function importAgreementPrivateKey(
  encoded: string,
  cryptoImpl: Crypto,
): Promise<CryptoKey> {
  return cryptoImpl.subtle.importKey(
    "pkcs8",
    decodeBase64UrlStrict(encoded, "invalid_identity"),
    { name: "X25519" },
    false,
    ["deriveBits"],
  );
}

async function deriveWrapKey(
  sharedSecret: Uint8Array<ArrayBuffer>,
  aadInput: { suite: string; groupId: string; recipientAuthSub: string; recipientFingerprint: string },
  cryptoImpl: Crypto,
): Promise<CryptoKey> {
  const baseKey = await cryptoImpl.subtle.importKey(
    "raw",
    sharedSecret,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return cryptoImpl.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: utf8Encode(writeWrapAadJson(aadInput)),
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export function generateGroupKey(options: BrowserCryptoOptions = {}): Uint8Array<ArrayBuffer> {
  return randomBytes(MESSAGE_GROUP_KEY_BYTES, options);
}

export interface WrapRecipientInput {
  recipientAuthSub: string;
  publicIdentity: MessagePublicIdentityDocument | string;
}

export interface CreatedGroupWraps {
  groupKey: Uint8Array<ArrayBuffer>;
  wraps: MessageWrapFields[];
}

/** Wrap one random group key for every initial recipient (including self). */
export async function createGroupKeyAndWraps(
  input: {
    groupId: string;
    creatorAuthSub: string;
    recipients: readonly WrapRecipientInput[];
    groupKey?: Uint8Array<ArrayBuffer>;
  },
  options: BrowserCryptoOptions = {},
): Promise<CreatedGroupWraps> {
  const cryptoImpl = resolveCrypto(options);
  await assertE2eeSupport(options);
  const groupKey = input.groupKey ?? generateGroupKey(options);
  if (groupKey.length !== MESSAGE_GROUP_KEY_BYTES) {
    throw new MessageProtocolError("invalid_wrap", "group key must be 32 bytes");
  }
  if (input.recipients.length === 0) {
    throw new MessageProtocolError("invalid_wrap", "at least one wrap recipient is required");
  }
  const seen = new Set<string>();
  const wraps: MessageWrapFields[] = [];
  for (const recipient of input.recipients) {
    if (seen.has(recipient.recipientAuthSub)) {
      throw new MessageProtocolError("invalid_wrap", "duplicate wrap recipient");
    }
    seen.add(recipient.recipientAuthSub);
    const publicJson =
      typeof recipient.publicIdentity === "string"
        ? recipient.publicIdentity
        : writePublicIdentityJson(recipient.publicIdentity);
    const verified = await verifyPublicIdentityJson(publicJson, undefined, options);
    const ephemeral = await cryptoImpl.subtle.generateKey(
      { name: "X25519" },
      true,
      ["deriveBits"],
    );
    const ephemeralPublicKey = encodeBase64Url(
      new Uint8Array(await cryptoImpl.subtle.exportKey("raw", ephemeral.publicKey)),
    );
    const recipientPublicKey = await importAgreementPublicKey(
      verified.document.agreementPublicKey,
      cryptoImpl,
    );
    const shared = new Uint8Array(
      await cryptoImpl.subtle.deriveBits(
        { name: "X25519", public: recipientPublicKey },
        ephemeral.privateKey,
        256,
      ),
    );
    const aadInput = {
      suite: MESSAGE_E2EE_SUITE,
      groupId: input.groupId,
      recipientAuthSub: recipient.recipientAuthSub,
      recipientFingerprint: verified.fingerprint,
    };
    const wrapKey = await deriveWrapKey(shared, aadInput, cryptoImpl);
    const nonce = randomBytes(MESSAGE_WRAP_NONCE_BYTES, options);
    const ciphertext = new Uint8Array(
      await cryptoImpl.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: nonce,
          additionalData: utf8Encode(writeWrapAadJson(aadInput)),
          tagLength: 128,
        },
        wrapKey,
        groupKey,
      ),
    );
    if (ciphertext.length !== MESSAGE_WRAP_KEY_BYTES) {
      throw new MessageProtocolError("invalid_wrap", "unexpected wrapped key size");
    }
    wraps.push({
      groupId: input.groupId,
      recipientAuthSub: recipient.recipientAuthSub,
      suite: MESSAGE_E2EE_SUITE,
      recipientFingerprint: verified.fingerprint,
      ephemeralPublicKey,
      nonce: encodeBase64Url(nonce),
      wrappedKey: encodeBase64Url(ciphertext),
      createdByAuthSub: input.creatorAuthSub,
    });
  }
  return { groupKey, wraps };
}

/** Unwrap a caller's own wrap with the browser-held identity private key. */
export async function unwrapGroupKey(
  wrapInput: MessageWrapFields,
  privateIdentity: BrowserPrivateIdentity,
  options: BrowserCryptoOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoImpl = resolveCrypto(options);
  const wrap = validateWrapFields(wrapInput);
  const fingerprint = await computeIdentityFingerprint(privateIdentity);
  if (wrap.recipientFingerprint !== fingerprint) {
    throw new MessageProtocolError(
      "invalid_wrap",
      "wrap is bound to a different identity fingerprint",
    );
  }
  const ephemeralPublic = await importAgreementPublicKey(
    wrap.ephemeralPublicKey,
    cryptoImpl,
  );
  const privateKey = await importAgreementPrivateKey(
    privateIdentity.agreementPrivateKey,
    cryptoImpl,
  );
  const shared = new Uint8Array(
    await cryptoImpl.subtle.deriveBits(
      { name: "X25519", public: ephemeralPublic },
      privateKey,
      256,
    ),
  );
  const aadInput = {
    suite: wrap.suite,
    groupId: wrap.groupId,
    recipientAuthSub: wrap.recipientAuthSub,
    recipientFingerprint: wrap.recipientFingerprint,
  };
  const wrapKey = await deriveWrapKey(shared, aadInput, cryptoImpl);
  try {
    const plaintext = await cryptoImpl.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: decodeBase64UrlStrict(wrap.nonce, "invalid_wrap"),
        additionalData: utf8Encode(writeWrapAadJson(aadInput)),
        tagLength: 128,
      },
      wrapKey,
      decodeBase64UrlStrict(wrap.wrappedKey, "invalid_wrap"),
    );
    const groupKey = new Uint8Array(plaintext);
    if (groupKey.length !== MESSAGE_GROUP_KEY_BYTES) {
      throw new MessageProtocolError("invalid_wrap", "invalid group key length");
    }
    return groupKey;
  } catch (error) {
    if (error instanceof MessageProtocolError) throw error;
    throw new MessageProtocolError("invalid_wrap", "group key could not be unwrapped");
  }
}

export interface PayloadEnvelopeContext {
  sourceApp: string;
  groupId: string;
  rootMessageId?: string;
}

/** Encrypt one validated payload for an E2EE group/thread message. */
export async function encryptE2eeEnvelope(
  payload: MessageStructuredPayload,
  groupKey: Uint8Array<ArrayBuffer>,
  context: PayloadEnvelopeContext,
  options: BrowserCryptoOptions = {},
): Promise<string> {
  const cryptoImpl = resolveCrypto(options);
  if (groupKey.length !== MESSAGE_GROUP_KEY_BYTES) {
    throw new MessageProtocolError("invalid_envelope", "invalid group key length");
  }
  const validated = validateMessageStructuredPayload(payload);
  const payloadBytes = utf8Encode(writeCanonicalPayloadJson(validated));
  const nonce = randomBytes(MESSAGE_BACKUP_NONCE_BYTES, options);
  const aad = encodePayloadAad({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    sourceApp: context.sourceApp,
    groupId: context.groupId,
    ...(context.rootMessageId === undefined ? {} : { rootMessageId: context.rootMessageId }),
  });
  const key = await cryptoImpl.subtle.importKey(
    "raw",
    groupKey,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = new Uint8Array(
    await cryptoImpl.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: 128 },
      key,
      payloadBytes,
    ),
  );
  return encodeContentEnvelope(
    buildEncryptedEnvelopeBody({
      protection: "e2ee",
      suite: MESSAGE_E2EE_SUITE,
      nonce,
      ciphertext,
    }),
  );
}

/** Decrypt one E2EE envelope locally in the browser with the group key. */
export async function decryptE2eeEnvelope(
  envelope: string,
  groupKey: Uint8Array<ArrayBuffer>,
  context: PayloadEnvelopeContext,
  options: BrowserCryptoOptions = {},
): Promise<MessageStructuredPayload> {
  const cryptoImpl = resolveCrypto(options);
  if (groupKey.length !== MESSAGE_GROUP_KEY_BYTES) {
    throw new MessageProtocolError("invalid_envelope", "invalid group key length");
  }
  const decoded = decodeContentEnvelope(envelope);
  if (decoded.body.protection !== "e2ee" || decoded.body.suite !== MESSAGE_E2EE_SUITE) {
    throw new MessageProtocolError("invalid_envelope", "envelope is not an E2EE envelope");
  }
  const aad = encodePayloadAad({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    sourceApp: context.sourceApp,
    groupId: context.groupId,
    ...(context.rootMessageId === undefined ? {} : { rootMessageId: context.rootMessageId }),
  });
  const key = await cryptoImpl.subtle.importKey(
    "raw",
    groupKey,
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  let plaintext: ArrayBuffer;
  try {
    plaintext = await cryptoImpl.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: decodeBase64UrlStrict(decoded.body.nonce, "invalid_envelope"),
        additionalData: aad,
        tagLength: 128,
      },
      key,
      decodeBase64UrlStrict(decoded.body.ciphertext, "invalid_envelope"),
    );
  } catch {
    throw new MessageProtocolError("invalid_envelope", "E2EE message could not be decrypted");
  }
  const text = utf8DecodeStrict(new Uint8Array(plaintext));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new MessageProtocolError("invalid_payload", "decrypted payload is not valid JSON");
  }
  const payload = validateMessageStructuredPayload(parsed);
  if (writeCanonicalPayloadJson(payload) !== text) {
    throw new MessageProtocolError("invalid_payload", "decrypted payload is not canonical");
  }
  return payload;
}

// --- Browser local private-key storage (IndexedDB) ---

export interface StoredLocalIdentity {
  authSub: string;
  identityFingerprint: string;
  publicIdentityJson: string;
  privateIdentity: BrowserPrivateIdentity;
  savedAt: number;
}

export interface BrowserIdentityStorage {
  load(authSub: string): Promise<StoredLocalIdentity | null>;
  save(record: StoredLocalIdentity): Promise<void>;
  delete(authSub: string): Promise<void>;
}

const IDB_NAME = "web-starter-message-crypto";
const IDB_STORE = "identities";
const IDB_VERSION = 1;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openIdentityDb(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof globalThis.indexedDB === "undefined") {
      reject(new Error("IndexedDB is unavailable in this browser"));
      return;
    }
    const request = globalThis.indexedDB.open(IDB_NAME, IDB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(IDB_STORE)) {
        database.createObjectStore(IDB_STORE, { keyPath: "authSub" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

function isStoredLocalIdentity(value: unknown): value is StoredLocalIdentity {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (
    typeof record.authSub !== "string" ||
    typeof record.identityFingerprint !== "string" ||
    typeof record.publicIdentityJson !== "string" ||
    typeof record.savedAt !== "number" ||
    typeof record.privateIdentity !== "object" ||
    record.privateIdentity === null
  ) {
    return false;
  }
  try {
    parsePrivateIdentity(JSON.stringify(record.privateIdentity));
    return true;
  } catch {
    return false;
  }
}

export const indexedDbIdentityStorage: BrowserIdentityStorage = {
  async load(authSub: string): Promise<StoredLocalIdentity | null> {
    const database = await openIdentityDb();
    try {
      const transaction = database.transaction(IDB_STORE, "readonly");
      const value = await requestToPromise(
        transaction.objectStore(IDB_STORE).get(authSub),
      );
      return isStoredLocalIdentity(value) ? value : null;
    } finally {
      database.close();
    }
  },
  async save(record: StoredLocalIdentity): Promise<void> {
    const database = await openIdentityDb();
    try {
      const transaction = database.transaction(IDB_STORE, "readwrite");
      await requestToPromise(transaction.objectStore(IDB_STORE).put(record));
    } finally {
      database.close();
    }
  },
  async delete(authSub: string): Promise<void> {
    const database = await openIdentityDb();
    try {
      const transaction = database.transaction(IDB_STORE, "readwrite");
      await requestToPromise(transaction.objectStore(IDB_STORE).delete(authSub));
    } finally {
      database.close();
    }
  },
};

export interface SaveLocalIdentityInput {
  authSub: string;
  identity: GeneratedBrowserIdentity | RestoredBrowserIdentity;
  savedAt?: number;
}

export async function saveLocalIdentity(
  input: SaveLocalIdentityInput,
  storage: BrowserIdentityStorage = indexedDbIdentityStorage,
): Promise<void> {
  await storage.save({
    authSub: input.authSub,
    identityFingerprint: input.identity.fingerprint,
    publicIdentityJson: input.identity.publicIdentityJson,
    privateIdentity: input.identity.privateIdentity,
    savedAt: input.savedAt ?? Math.floor(Date.now() / 1000),
  });
}

export async function loadLocalIdentity(
  authSub: string,
  storage: BrowserIdentityStorage = indexedDbIdentityStorage,
): Promise<RestoredBrowserIdentity | null> {
  const stored = await storage.load(authSub);
  if (stored === null) return null;
  if (!MESSAGE_FINGERPRINT_PATTERN.test(stored.identityFingerprint)) return null;
  try {
    const restored = await reconstructPublicIdentity(stored.privateIdentity);
    if (
      restored.fingerprint !== stored.identityFingerprint ||
      restored.publicIdentityJson !== stored.publicIdentityJson
    ) {
      return null;
    }
    return restored;
  } catch {
    return null;
  }
}

export async function deleteLocalIdentity(
  authSub: string,
  storage: BrowserIdentityStorage = indexedDbIdentityStorage,
): Promise<void> {
  await storage.delete(authSub);
}

// Re-export a few protocol constants used by UI copy so client components
// import one browser-safe module surface.
export {
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_GROUP_DISPLAY_NAME_MAX_CODE_POINTS,
  MESSAGE_GROUP_DISPLAY_NAME_MAX_BYTES,
  MESSAGE_PAYLOAD_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MESSAGE_E2EE_SUITE,
} from "./message-crypto-protocol";

void validateNotificationPath;
void MESSAGE_B64URL_KEY_32_CHARS;
void MESSAGE_B64URL_NONCE_12_CHARS;
void MESSAGE_B64URL_SIGNATURE_64_CHARS;
void MESSAGE_B64URL_WRAP_48_CHARS;
void MESSAGE_WRAP_EPHEMERAL_KEY_BYTES;
void bytesToHex;
void MESSAGE_WRAP_EPHEMERAL_KEY_BYTES;
