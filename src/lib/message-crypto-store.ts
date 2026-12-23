/**
 * Server-only storage for E2EE public identities, encrypted identity backups,
 * per-group key wraps, and the prepared-send envelope cache. No private keys,
 * group keys, recovery codes, or plaintext E2EE content are ever stored here.
 */
import { createHash } from "node:crypto";
import { getDb } from "./db";
import { isRecord } from "./guards";
import {
  MESSAGE_E2EE_SUITE,
  MessageProtocolError,
  validateBackupMetadata,
  validateMessageStructuredPayload,
  validateNotificationPath,
  validatePublicIdentityDocument,
  validateWrapFields,
  writeIdentityUnsignedJson,
  writePublicIdentityJson,
  type MessageBackupMetadata,
  type MessagePublicIdentityDocument,
  type MessageStructuredPayload,
  type MessageWrapFields,
} from "./message-crypto-protocol";

export type MessageCryptoStoreErrorCode =
  | "invalid_input"
  | "conflict"
  | "stale_state"
  | "forbidden"
  | "not_found"
  | "expired"
  | "write_once";

export class MessageCryptoStoreError extends Error {
  readonly code: MessageCryptoStoreErrorCode;

  constructor(code: MessageCryptoStoreErrorCode, message: string) {
    super(message);
    this.name = "MessageCryptoStoreError";
    this.code = code;
  }
}

function nowSeconds(now?: number): number {
  if (now !== undefined) {
    if (!Number.isSafeInteger(now) || now <= 0) {
      throw new MessageCryptoStoreError("invalid_input", "invalid timestamp");
    }
    return now;
  }
  return Math.floor(Date.now() / 1000);
}

const VISIBLE_REF = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;

function assertVisibleRef(value: string, field: string): string {
  if (typeof value !== "string" || !VISIBLE_REF.test(value)) {
    throw new MessageCryptoStoreError("invalid_input", `invalid ${field}`);
  }
  return value;
}

function computeIdentityFingerprint(
  document: Pick<
    MessagePublicIdentityDocument,
    "suite" | "agreementPublicKey" | "signingPublicKey"
  >,
): string {
  return createHash("sha256")
    .update(writeIdentityUnsignedJson(document), "utf8")
    .digest("hex");
}

export interface PublicIdentityInput {
  publicIdentityJson: string;
  fingerprint?: string;
}

export interface NormalizedPublicIdentity {
  document: MessagePublicIdentityDocument;
  publicIdentityJson: string;
  fingerprint: string;
  suite: typeof MESSAGE_E2EE_SUITE;
}

/** Validate canonical public identity JSON and derive its SHA-256 fingerprint. */
export function normalizePublicIdentityInput(
  input: PublicIdentityInput,
): NormalizedPublicIdentity {
  if (!isRecord(input) || typeof input.publicIdentityJson !== "string") {
    throw new MessageCryptoStoreError("invalid_input", "invalid public identity");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.publicIdentityJson);
  } catch {
    throw new MessageCryptoStoreError("invalid_input", "public identity is not valid JSON");
  }
  let document: MessagePublicIdentityDocument;
  try {
    document = validatePublicIdentityDocument(parsed);
  } catch (error) {
    if (error instanceof MessageProtocolError) {
      throw new MessageCryptoStoreError("invalid_input", error.message);
    }
    throw error;
  }
  const canonical = writePublicIdentityJson(document);
  if (canonical !== input.publicIdentityJson) {
    throw new MessageCryptoStoreError("invalid_input", "public identity is not canonical JSON");
  }
  const fingerprint = computeIdentityFingerprint(document);
  if (input.fingerprint !== undefined && input.fingerprint !== fingerprint) {
    throw new MessageCryptoStoreError("invalid_input", "identity fingerprint mismatch");
  }
  return {
    document,
    publicIdentityJson: canonical,
    fingerprint,
    suite: MESSAGE_E2EE_SUITE,
  };
}

export interface StoredCryptoIdentity {
  authSub: string;
  publicIdentityJson: string;
  fingerprint: string;
  suite: string;
  createdAt: number;
}

interface IdentityRow {
  auth_sub: string;
  public_identity_json: string;
  fingerprint: string;
  suite: string;
  created_at: number;
}

function toStoredIdentity(row: IdentityRow): StoredCryptoIdentity {
  return {
    authSub: row.auth_sub,
    publicIdentityJson: row.public_identity_json,
    fingerprint: row.fingerprint,
    suite: row.suite,
    createdAt: row.created_at,
  };
}

export function getCryptoIdentity(authSub: string): StoredCryptoIdentity | null {
  assertVisibleRef(authSub, "auth subject");
  const row = getDb()
    .prepare(
      `SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
       FROM message_crypto_identities WHERE auth_sub = ?`,
    )
    .get(authSub) as IdentityRow | undefined;
  return row ? toStoredIdentity(row) : null;
}

export interface StoredCryptoBackup {
  authSub: string;
  identityFingerprint: string;
  suite: string;
  kdf: string;
  kdfIterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  version: number;
  updatedAt: number;
}

interface BackupRow {
  auth_sub: string;
  identity_fingerprint: string;
  suite: string;
  kdf: string;
  kdf_iterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
  version: number;
  updated_at: number;
}

function toStoredBackup(row: BackupRow): StoredCryptoBackup {
  return {
    authSub: row.auth_sub,
    identityFingerprint: row.identity_fingerprint,
    suite: row.suite,
    kdf: row.kdf,
    kdfIterations: row.kdf_iterations,
    salt: row.salt,
    nonce: row.nonce,
    ciphertext: row.ciphertext,
    version: row.version,
    updatedAt: row.updated_at,
  };
}

export function getCryptoBackup(authSub: string): StoredCryptoBackup | null {
  assertVisibleRef(authSub, "auth subject");
  const row = getDb()
    .prepare(
      `SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt,
              nonce, ciphertext, version, updated_at
       FROM message_crypto_backups WHERE auth_sub = ?`,
    )
    .get(authSub) as BackupRow | undefined;
  return row ? toStoredBackup(row) : null;
}

export interface CryptoReadiness {
  identity: StoredCryptoIdentity | null;
  backup: StoredCryptoBackup | null;
  ready: boolean;
  backupVersion: number | null;
}

/** E2EE readiness requires both a registered identity and its complete backup. */
export function getCryptoReadiness(authSub: string): CryptoReadiness {
  const identity = getCryptoIdentity(authSub);
  const backup = getCryptoBackup(authSub);
  return {
    identity,
    backup,
    ready:
      identity !== null &&
      backup !== null &&
      backup.identityFingerprint === identity.fingerprint,
    backupVersion: backup?.version ?? null,
  };
}

export interface CryptoRecipientReadiness {
  identityFingerprint: string;
  publicIdentityJson: string;
  ready: boolean;
}

/**
 * Internal recipient preflight map. Callers must not render raw auth subjects.
 */
export function getCryptoRecipientReadiness(
  authSubs: readonly string[],
): Record<string, CryptoRecipientReadiness | null> {
  const unique = [...new Set(authSubs)];
  const result: Record<string, CryptoRecipientReadiness | null> = {};
  for (const authSub of unique) {
    const readiness = getCryptoReadiness(authSub);
    if (readiness.identity === null || !readiness.ready) {
      result[authSub] = null;
      continue;
    }
    result[authSub] = {
      identityFingerprint: readiness.identity.fingerprint,
      publicIdentityJson: readiness.identity.publicIdentityJson,
      ready: true,
    };
  }
  return result;
}

export type CreateCryptoIdentityResult =
  | { status: "created"; identity: StoredCryptoIdentity }
  | { status: "conflict"; identity: StoredCryptoIdentity };

/** Create-only identity registration; never overwrites an existing identity. */
export function createCryptoIdentity(input: {
  authSub: string;
  publicIdentityJson: string;
  fingerprint?: string;
  now?: number;
}): CreateCryptoIdentityResult {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  const normalized = normalizePublicIdentityInput({
    publicIdentityJson: input.publicIdentityJson,
    ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
  });
  const now = nowSeconds(input.now);
  const db = getDb();
  let result: CreateCryptoIdentityResult = {
    status: "created",
    identity: {
      authSub,
      publicIdentityJson: normalized.publicIdentityJson,
      fingerprint: normalized.fingerprint,
      suite: normalized.suite,
      createdAt: now,
    },
  };
  const create = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
         FROM message_crypto_identities WHERE auth_sub = ?`,
      )
      .get(authSub) as IdentityRow | undefined;
    if (existing) {
      result = { status: "conflict", identity: toStoredIdentity(existing) };
      return;
    }
    db.prepare(
      `INSERT INTO message_crypto_identities
        (auth_sub, public_identity_json, fingerprint, suite, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      authSub,
      normalized.publicIdentityJson,
      normalized.fingerprint,
      normalized.suite,
      now,
    );
  });
  create();
  return result;
}

export interface BackupWriteInput {
  authSub: string;
  metadata: Omit<MessageBackupMetadata, "authSub" | "identityFingerprint" | "version" | "suite">;
  now?: number;
}

function validatedBackupMetadata(
  authSub: string,
  fingerprint: string,
  metadata: BackupWriteInput["metadata"],
  version: number,
): MessageBackupMetadata {
  const parsed = validateBackupMetadata({
    ...metadata,
    authSub,
    identityFingerprint: fingerprint,
    suite: MESSAGE_E2EE_SUITE,
    version,
  });
  return parsed;
}

export type CreateBackupResult =
  | { status: "created"; backup: StoredCryptoBackup }
  | { status: "conflict"; backup: StoredCryptoBackup }
  | { status: "identity_missing" }
  | { status: "fingerprint_mismatch" };

/**
 * Initial encrypted backup creation (crash-safe half-setup retry). Requires an
 * existing registered identity whose fingerprint matches the backup binding.
 */
export function createInitialCryptoBackup(
  input: BackupWriteInput & { identityFingerprint?: string },
): CreateBackupResult {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  const now = nowSeconds(input.now);
  const db = getDb();
  const identity = getCryptoIdentity(authSub);
  if (identity === null) return { status: "identity_missing" };
  if (
    input.identityFingerprint !== undefined &&
    input.identityFingerprint !== identity.fingerprint
  ) {
    return { status: "fingerprint_mismatch" };
  }
  const metadata = validatedBackupMetadata(authSub, identity.fingerprint, input.metadata, 1);
  let result: CreateBackupResult;
  const create = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt,
                nonce, ciphertext, version, updated_at
         FROM message_crypto_backups WHERE auth_sub = ?`,
      )
      .get(authSub) as BackupRow | undefined;
    if (existing) {
      result = { status: "conflict", backup: toStoredBackup(existing) };
      return;
    }
    db.prepare(
      `INSERT INTO message_crypto_backups
        (auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt,
         nonce, ciphertext, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      authSub,
      identity.fingerprint,
      metadata.suite,
      metadata.kdf,
      metadata.kdfIterations,
      metadata.salt,
      metadata.nonce,
      metadata.ciphertext,
      metadata.version,
      now,
    );
    result = {
      status: "created",
      backup: {
        authSub,
        identityFingerprint: identity.fingerprint,
        suite: metadata.suite,
        kdf: metadata.kdf,
        kdfIterations: metadata.kdfIterations,
        salt: metadata.salt,
        nonce: metadata.nonce,
        ciphertext: metadata.ciphertext,
        version: metadata.version,
        updatedAt: now,
      },
    };
  });
  create();
  return result!;
}

export interface UpdateBackupInput extends BackupWriteInput {
  expectedVersion: number;
  identityFingerprint?: string;
}

export type UpdateBackupResult =
  | { status: "updated"; backup: StoredCryptoBackup }
  | { status: "conflict"; backup: StoredCryptoBackup | null }
  | { status: "identity_missing" }
  | { status: "fingerprint_mismatch" };

/** Monotonic backup_version compare-and-swap for concurrent device writes. */
export function updateCryptoBackup(input: UpdateBackupInput): UpdateBackupResult {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new MessageCryptoStoreError("invalid_input", "invalid expected backup version");
  }
  const now = nowSeconds(input.now);
  const db = getDb();
  const identity = getCryptoIdentity(authSub);
  if (identity === null) return { status: "identity_missing" };
  if (
    input.identityFingerprint !== undefined &&
    input.identityFingerprint !== identity.fingerprint
  ) {
    return { status: "fingerprint_mismatch" };
  }
  const metadata = validatedBackupMetadata(
    authSub,
    identity.fingerprint,
    input.metadata,
    input.expectedVersion + 1,
  );
  let result: UpdateBackupResult;
  const update = db.transaction(() => {
    const existing = db
      .prepare(
        `SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt,
                nonce, ciphertext, version, updated_at
         FROM message_crypto_backups WHERE auth_sub = ?`,
      )
      .get(authSub) as BackupRow | undefined;
    if (!existing || existing.version !== input.expectedVersion) {
      result = {
        status: "conflict",
        backup: existing ? toStoredBackup(existing) : null,
      };
      return;
    }
    db.prepare(
      `UPDATE message_crypto_backups
       SET identity_fingerprint = ?, suite = ?, kdf = ?, kdf_iterations = ?,
           salt = ?, nonce = ?, ciphertext = ?, version = ?, updated_at = ?
       WHERE auth_sub = ? AND version = ?`,
    ).run(
      identity.fingerprint,
      metadata.suite,
      metadata.kdf,
      metadata.kdfIterations,
      metadata.salt,
      metadata.nonce,
      metadata.ciphertext,
      metadata.version,
      now,
      authSub,
      input.expectedVersion,
    );
    result = {
      status: "updated",
      backup: {
        authSub,
        identityFingerprint: identity.fingerprint,
        suite: metadata.suite,
        kdf: metadata.kdf,
        kdfIterations: metadata.kdfIterations,
        salt: metadata.salt,
        nonce: metadata.nonce,
        ciphertext: metadata.ciphertext,
        version: metadata.version,
        updatedAt: now,
      },
    };
  });
  update();
  return result!;
}

export interface ResetCryptoIdentityInput {
  authSub: string;
  expectedFingerprint: string;
  expectedBackupVersion: number;
  publicIdentityJson: string;
  fingerprint?: string;
  metadata: BackupWriteInput["metadata"];
  now?: number;
}

export type ResetCryptoIdentityResult =
  | {
      status: "reset";
      identity: StoredCryptoIdentity;
      backup: StoredCryptoBackup;
      deletedWraps: number;
    }
  | { status: "conflict"; currentFingerprint: string | null; currentBackupVersion: number | null };

/**
 * Explicit confirmed identity reset (P21-A). A single transaction CAS'd on the
 * current identity fingerprint + backup version replaces identity/backup,
 * deletes only wraps where the caller is the recipient (caller-created wraps
 * for others stay), and clears caller prepared sends. Old group keys are not
 * rotated or revoked.
 */
export function resetCryptoIdentity(input: ResetCryptoIdentityInput): ResetCryptoIdentityResult {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  if (
    typeof input.expectedFingerprint !== "string" ||
    !/^[0-9a-f]{64}$/.test(input.expectedFingerprint)
  ) {
    throw new MessageCryptoStoreError("invalid_input", "invalid expected fingerprint");
  }
  if (!Number.isSafeInteger(input.expectedBackupVersion) || input.expectedBackupVersion < 1) {
    throw new MessageCryptoStoreError("invalid_input", "invalid expected backup version");
  }
  const normalized = normalizePublicIdentityInput({
    publicIdentityJson: input.publicIdentityJson,
    ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
  });
  const newBackupVersion = input.expectedBackupVersion + 1;
  const metadata = validatedBackupMetadata(
    authSub,
    normalized.fingerprint,
    input.metadata,
    newBackupVersion,
  );
  const now = nowSeconds(input.now);
  const db = getDb();
  let result: ResetCryptoIdentityResult;
  const reset = db.transaction(() => {
    const identityRow = db
      .prepare(
        `SELECT auth_sub, public_identity_json, fingerprint, suite, created_at
         FROM message_crypto_identities WHERE auth_sub = ?`,
      )
      .get(authSub) as IdentityRow | undefined;
    const backupRow = db
      .prepare(
        `SELECT auth_sub, identity_fingerprint, suite, kdf, kdf_iterations, salt,
                nonce, ciphertext, version, updated_at
         FROM message_crypto_backups WHERE auth_sub = ?`,
      )
      .get(authSub) as BackupRow | undefined;
    if (
      !identityRow ||
      !backupRow ||
      identityRow.fingerprint !== input.expectedFingerprint ||
      backupRow.version !== input.expectedBackupVersion
    ) {
      result = {
        status: "conflict",
        currentFingerprint: identityRow?.fingerprint ?? null,
        currentBackupVersion: backupRow?.version ?? null,
      };
      return;
    }
    db.prepare(
      `UPDATE message_crypto_identities
       SET public_identity_json = ?, fingerprint = ?, suite = ?, created_at = ?
       WHERE auth_sub = ?`,
    ).run(
      normalized.publicIdentityJson,
      normalized.fingerprint,
      normalized.suite,
      now,
      authSub,
    );
    db.prepare(
      `UPDATE message_crypto_backups
       SET identity_fingerprint = ?, suite = ?, kdf = ?, kdf_iterations = ?,
           salt = ?, nonce = ?, ciphertext = ?, version = ?, updated_at = ?
       WHERE auth_sub = ?`,
    ).run(
      normalized.fingerprint,
      metadata.suite,
      metadata.kdf,
      metadata.kdfIterations,
      metadata.salt,
      metadata.nonce,
      metadata.ciphertext,
      metadata.version,
      now,
      authSub,
    );
    const deleted = db
      .prepare("DELETE FROM message_crypto_group_wraps WHERE recipient_auth_sub = ?")
      .run(authSub);
    db.prepare("DELETE FROM message_prepared_sends WHERE auth_sub = ?").run(authSub);
    result = {
      status: "reset",
      identity: {
        authSub,
        publicIdentityJson: normalized.publicIdentityJson,
        fingerprint: normalized.fingerprint,
        suite: normalized.suite,
        createdAt: now,
      },
      backup: {
        authSub,
        identityFingerprint: normalized.fingerprint,
        suite: metadata.suite,
        kdf: metadata.kdf,
        kdfIterations: metadata.kdfIterations,
        salt: metadata.salt,
        nonce: metadata.nonce,
        ciphertext: metadata.ciphertext,
        version: metadata.version,
        updatedAt: now,
      },
      deletedWraps: deleted.changes,
    };
  });
  reset();
  return result!;
}

export interface StoredGroupWrap extends MessageWrapFields {
  createdAt: number;
}

interface WrapRow {
  group_id: string;
  recipient_auth_sub: string;
  suite: string;
  recipient_fingerprint: string;
  ephemeral_public_key: string;
  nonce: string;
  wrapped_key: string;
  created_by_auth_sub: string;
  created_at: number;
}

function toStoredWrap(row: WrapRow): StoredGroupWrap {
  return {
    groupId: row.group_id,
    recipientAuthSub: row.recipient_auth_sub,
    suite: row.suite,
    recipientFingerprint: row.recipient_fingerprint,
    ephemeralPublicKey: row.ephemeral_public_key,
    nonce: row.nonce,
    wrappedKey: row.wrapped_key,
    createdByAuthSub: row.created_by_auth_sub,
    createdAt: row.created_at,
  };
}

function validateWrapInput(value: unknown): MessageWrapFields {
  try {
    return validateWrapFields(value);
  } catch (error) {
    if (error instanceof MessageProtocolError) {
      throw new MessageCryptoStoreError("invalid_input", error.message);
    }
    throw error;
  }
}

function sameStoredWrap(row: WrapRow, wrap: MessageWrapFields): boolean {
  return (
    row.group_id === wrap.groupId &&
    row.recipient_auth_sub === wrap.recipientAuthSub &&
    row.suite === wrap.suite &&
    row.recipient_fingerprint === wrap.recipientFingerprint &&
    row.ephemeral_public_key === wrap.ephemeralPublicKey &&
    row.nonce === wrap.nonce &&
    row.wrapped_key === wrap.wrappedKey &&
    row.created_by_auth_sub === wrap.createdByAuthSub
  );
}

export interface WriteInitialWrapsInput {
  groupId: string;
  callerAuthSub: string;
  groupCreatorAuthSub: string;
  activeRoster: readonly string[];
  wraps: readonly MessageWrapFields[];
  now?: number;
}

export interface WriteWrapsResult {
  inserted: number;
  unchanged: number;
}

/**
 * Initial creator wrap bundle commit in one app transaction. The recipient set
 * must exactly equal the active initial roster; existing rows are write-once
 * (identical retry allowed, overwrite rejected).
 */
export function writeInitialCryptoGroupWraps(input: WriteInitialWrapsInput): WriteWrapsResult {
  const groupId = assertVisibleRef(input.groupId, "group id");
  const caller = assertVisibleRef(input.callerAuthSub, "auth subject");
  const creator = assertVisibleRef(input.groupCreatorAuthSub, "group creator");
  if (caller !== creator) {
    throw new MessageCryptoStoreError("forbidden", "only the group creator may write initial wraps");
  }
  if (input.activeRoster.length === 0) {
    throw new MessageCryptoStoreError("invalid_input", "active roster is required");
  }
  const roster = [...new Set(input.activeRoster.map((sub) => assertVisibleRef(sub, "roster member")))];
  if (roster.length !== input.activeRoster.length) {
    throw new MessageCryptoStoreError("invalid_input", "duplicate roster member");
  }
  const wraps = input.wraps.map(validateWrapInput);
  if (wraps.length !== roster.length) {
    throw new MessageCryptoStoreError("invalid_input", "wrap recipient set must match the active roster");
  }
  const rosterSet = new Set(roster);
  const seen = new Set<string>();
  for (const wrap of wraps) {
    if (wrap.groupId !== groupId) {
      throw new MessageCryptoStoreError("invalid_input", "wrap group id mismatch");
    }
    if (wrap.createdByAuthSub !== caller) {
      throw new MessageCryptoStoreError("forbidden", "wrap creator mismatch");
    }
    if (!rosterSet.has(wrap.recipientAuthSub) || seen.has(wrap.recipientAuthSub)) {
      throw new MessageCryptoStoreError("invalid_input", "wrap recipient set must match the active roster");
    }
    seen.add(wrap.recipientAuthSub);
  }
  const now = nowSeconds(input.now);
  const db = getDb();
  let result: WriteWrapsResult = { inserted: 0, unchanged: 0 };
  const write = db.transaction(() => {
    let inserted = 0;
    let unchanged = 0;
    for (const wrap of wraps) {
      const identityRow = db
        .prepare(
          `SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`,
        )
        .get(wrap.recipientAuthSub) as { fingerprint: string } | undefined;
      if (!identityRow) {
        throw new MessageCryptoStoreError("not_found", "recipient has no registered identity");
      }
      if (identityRow.fingerprint !== wrap.recipientFingerprint) {
        throw new MessageCryptoStoreError("stale_state", "recipient identity fingerprint changed");
      }
      const existing = db
        .prepare(
          `SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint,
                  ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at
           FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`,
        )
        .get(groupId, wrap.recipientAuthSub) as WrapRow | undefined;
      if (existing) {
        if (!sameStoredWrap(existing, wrap)) {
          throw new MessageCryptoStoreError("write_once", "existing wrap cannot be overwritten");
        }
        unchanged += 1;
        continue;
      }
      db.prepare(
        `INSERT INTO message_crypto_group_wraps
          (group_id, recipient_auth_sub, suite, recipient_fingerprint,
           ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        groupId,
        wrap.recipientAuthSub,
        wrap.suite,
        wrap.recipientFingerprint,
        wrap.ephemeralPublicKey,
        wrap.nonce,
        wrap.wrappedKey,
        wrap.createdByAuthSub,
        now,
      );
      inserted += 1;
    }
    result = { inserted, unchanged };
  });
  write();
  return result;
}

export interface RepairWrapInput {
  groupId: string;
  callerAuthSub: string;
  recipientAuthSub: string;
  wrap: MessageWrapFields;
  activeRoster: readonly string[];
  callerIsActiveMember: boolean;
  groupCreatedAt: number;
  now?: number;
}

export type RepairWrapResult =
  | { status: "created"; wrap: StoredGroupWrap }
  | { status: "unchanged"; wrap: StoredGroupWrap };

/**
 * Active-member missing-wrap repair. Only current active roster recipients are
 * eligible, existing rows are never overwritten, and an identity created/reset
 * after the group cannot be repaired into that pre-existing group.
 */
export function createCryptoGroupWrapRepair(input: RepairWrapInput): RepairWrapResult {
  const groupId = assertVisibleRef(input.groupId, "group id");
  const caller = assertVisibleRef(input.callerAuthSub, "auth subject");
  const recipient = assertVisibleRef(input.recipientAuthSub, "auth subject");
  if (!input.callerIsActiveMember) {
    throw new MessageCryptoStoreError("forbidden", "active membership is required for wrap repair");
  }
  if (
    typeof input.groupCreatedAt !== "number" ||
    !Number.isSafeInteger(input.groupCreatedAt) ||
    input.groupCreatedAt <= 0
  ) {
    throw new MessageCryptoStoreError("invalid_input", "invalid group creation time");
  }
  const wrap = validateWrapInput(input.wrap);
  if (
    wrap.groupId !== groupId ||
    wrap.recipientAuthSub !== recipient ||
    wrap.createdByAuthSub !== caller
  ) {
    throw new MessageCryptoStoreError("invalid_input", "wrap repair binding mismatch");
  }
  if (!input.activeRoster.includes(recipient)) {
    throw new MessageCryptoStoreError("invalid_input", "recipient is not on the active roster");
  }
  const now = nowSeconds(input.now);
  const db = getDb();
  let result: RepairWrapResult;
  const repair = db.transaction(() => {
    const identityRow = db
      .prepare(
        `SELECT fingerprint, created_at FROM message_crypto_identities WHERE auth_sub = ?`,
      )
      .get(recipient) as { fingerprint: string; created_at: number } | undefined;
    if (!identityRow) {
      throw new MessageCryptoStoreError("not_found", "recipient has no registered identity");
    }
    if (identityRow.fingerprint !== wrap.recipientFingerprint) {
      throw new MessageCryptoStoreError("stale_state", "recipient identity fingerprint changed");
    }
    if (identityRow.created_at > input.groupCreatedAt) {
      throw new MessageCryptoStoreError(
        "stale_state",
        "cannot repair a wrap into a group predating the recipient's current identity",
      );
    }
    const existing = db
      .prepare(
        `SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint,
                ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at
         FROM message_crypto_group_wraps WHERE group_id = ? AND recipient_auth_sub = ?`,
      )
      .get(groupId, recipient) as WrapRow | undefined;
    if (existing) {
      if (!sameStoredWrap(existing, wrap)) {
        throw new MessageCryptoStoreError("write_once", "existing wrap cannot be overwritten");
      }
      result = { status: "unchanged", wrap: toStoredWrap(existing) };
      return;
    }
    db.prepare(
      `INSERT INTO message_crypto_group_wraps
        (group_id, recipient_auth_sub, suite, recipient_fingerprint,
         ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      groupId,
      recipient,
      wrap.suite,
      wrap.recipientFingerprint,
      wrap.ephemeralPublicKey,
      wrap.nonce,
      wrap.wrappedKey,
      wrap.createdByAuthSub,
      now,
    );
    result = {
      status: "created",
      wrap: { ...wrap, createdAt: now },
    };
  });
  repair();
  return result!;
}

/** Session-bound own-wrap read; requires active group membership. */
export function getOwnCryptoGroupWrap(input: {
  authSub: string;
  groupId: string;
  activeMember: boolean;
}): StoredGroupWrap | null {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  const groupId = assertVisibleRef(input.groupId, "group id");
  if (!input.activeMember) {
    throw new MessageCryptoStoreError("forbidden", "active membership is required");
  }
  const row = getDb()
    .prepare(
      `SELECT group_id, recipient_auth_sub, suite, recipient_fingerprint,
              ephemeral_public_key, nonce, wrapped_key, created_by_auth_sub, created_at
       FROM message_crypto_group_wraps
       WHERE group_id = ? AND recipient_auth_sub = ?`,
    )
    .get(groupId, authSub) as WrapRow | undefined;
  return row ? toStoredWrap(row) : null;
}

/** Active-wrap recipient auth subjects for a group (server-only minimal input). */
export function listCryptoGroupWrapRecipientSubjects(groupId: string): string[] {
  const group = assertVisibleRef(groupId, "group id");
  const rows = getDb()
    .prepare(
      "SELECT recipient_auth_sub FROM message_crypto_group_wraps WHERE group_id = ? ORDER BY recipient_auth_sub",
    )
    .all(group) as Array<{ recipient_auth_sub: string }>;
  return rows.map((row) => row.recipient_auth_sub);
}

export interface WrapCoverage {
  complete: boolean;
  present: number;
  required: number;
  missingCount: number;
  staleCount: number;
}

/**
 * Verify every active roster member has a wrap bound to their current
 * registered identity fingerprint. Missing/stale wraps block E2EE sends.
 */
export function getCryptoGroupWrapCoverage(
  groupId: string,
  activeRoster: readonly string[],
): WrapCoverage {
  const group = assertVisibleRef(groupId, "group id");
  const roster = [...new Set(activeRoster.map((sub) => assertVisibleRef(sub, "roster member")))];
  const db = getDb();
  let present = 0;
  let missingCount = 0;
  let staleCount = 0;
  for (const authSub of roster) {
    const wrap = db
      .prepare(
        `SELECT recipient_fingerprint FROM message_crypto_group_wraps
         WHERE group_id = ? AND recipient_auth_sub = ?`,
      )
      .get(group, authSub) as { recipient_fingerprint: string } | undefined;
    const identity = db
      .prepare(`SELECT fingerprint FROM message_crypto_identities WHERE auth_sub = ?`)
      .get(authSub) as { fingerprint: string } | undefined;
    if (!wrap) {
      missingCount += 1;
      continue;
    }
    if (!identity || identity.fingerprint !== wrap.recipient_fingerprint) {
      staleCount += 1;
      continue;
    }
    present += 1;
  }
  return {
    complete: roster.length > 0 && missingCount === 0 && staleCount === 0,
    present,
    required: roster.length,
    missingCount,
    staleCount,
  };
}

/** Hard group purge / message reset wrap cleanup (soft delete keeps wraps). */
export function deleteCryptoGroupWraps(groupId: string): number {
  const group = assertVisibleRef(groupId, "group id");
  return getDb()
    .prepare("DELETE FROM message_crypto_group_wraps WHERE group_id = ?")
    .run(group).changes;
}

export function deleteAllCryptoGroupWraps(): number {
  return getDb().prepare("DELETE FROM message_crypto_group_wraps").run().changes;
}

export const PREPARED_SEND_TTL_SECONDS = 31 * 24 * 60 * 60;
export const PREPARED_SEND_EXPIRED_RETENTION_SECONDS = 60 * 24 * 60 * 60;

export interface PreparedSend {
  authSub: string;
  route: string;
  idempotencyKey: string;
  requestHash: string;
  contentProtection: "e2ee" | "managed" | "plaintext";
  contentEnvelope: string;
  notificationPath: string | null;
  createdAt: number;
  expiresAt: number;
}

interface PreparedSendRow {
  auth_sub: string;
  route: string;
  idempotency_key: string;
  request_hash: string;
  content_protection: "e2ee" | "managed" | "plaintext";
  content_envelope: string;
  notification_path: string | null;
  created_at: number;
  expires_at: number;
}

function toPreparedSend(row: PreparedSendRow): PreparedSend {
  return {
    authSub: row.auth_sub,
    route: row.route,
    idempotencyKey: row.idempotency_key,
    requestHash: row.request_hash,
    contentProtection: row.content_protection,
    contentEnvelope: row.content_envelope,
    notificationPath: row.notification_path,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
}

export interface ReservePreparedSendInput {
  authSub: string;
  route: string;
  idempotencyKey: string;
  requestHash: string;
  contentProtection: PreparedSend["contentProtection"];
  contentEnvelope: string;
  notificationPath?: string | null;
  now?: number;
  ttlSeconds?: number;
}

export type ReservePreparedSendResult =
  | { status: "reserved"; prepared: PreparedSend }
  | { status: "reused"; prepared: PreparedSend }
  | { status: "conflict"; prepared: PreparedSend }
  | { status: "expired"; prepared: PreparedSend };

const ROUTE_PATTERN = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;
const IDEMPOTENCY_PATTERN = /^[^\s\u0000-\u001f\u007f-\u009f]{1,128}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const ENVELOPE_PATTERN = /^[A-Za-z0-9_-]{1,174763}$/;

/**
 * Atomically reserve or reuse one prepared-send envelope. Same idempotency key
 * + same request hash returns the persisted envelope; changed hash conflicts;
 * expired rows return a regenerate-key conflict and are never rebuilt silently.
 */
export function reservePreparedSend(input: ReservePreparedSendInput): ReservePreparedSendResult {
  const authSub = assertVisibleRef(input.authSub, "auth subject");
  if (!ROUTE_PATTERN.test(input.route)) {
    throw new MessageCryptoStoreError("invalid_input", "invalid prepared-send route");
  }
  if (!IDEMPOTENCY_PATTERN.test(input.idempotencyKey)) {
    throw new MessageCryptoStoreError("invalid_input", "invalid idempotency key");
  }
  if (!HASH_PATTERN.test(input.requestHash)) {
    throw new MessageCryptoStoreError("invalid_input", "invalid request hash");
  }
  if (
    input.contentProtection !== "e2ee" &&
    input.contentProtection !== "managed" &&
    input.contentProtection !== "plaintext"
  ) {
    throw new MessageCryptoStoreError("invalid_input", "invalid content protection");
  }
  if (!ENVELOPE_PATTERN.test(input.contentEnvelope)) {
    throw new MessageCryptoStoreError("invalid_input", "invalid content envelope");
  }
  let notificationPath: string | null = null;
  if (input.notificationPath !== undefined && input.notificationPath !== null) {
    try {
      notificationPath = validateNotificationPath(input.notificationPath);
    } catch (error) {
      if (error instanceof MessageProtocolError) {
        throw new MessageCryptoStoreError("invalid_input", error.message);
      }
      throw error;
    }
  }
  const now = nowSeconds(input.now);
  const ttl = input.ttlSeconds ?? PREPARED_SEND_TTL_SECONDS;
  if (!Number.isSafeInteger(ttl) || ttl <= 0) {
    throw new MessageCryptoStoreError("invalid_input", "invalid prepared-send ttl");
  }
  const expiresAt = now + ttl;
  const db = getDb();
  let result: ReservePreparedSendResult;
  const reserve = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT auth_sub, route, idempotency_key, request_hash, content_protection,
                content_envelope, notification_path, created_at, expires_at
         FROM message_prepared_sends
         WHERE auth_sub = ? AND route = ? AND idempotency_key = ?`,
      )
      .get(authSub, input.route, input.idempotencyKey) as PreparedSendRow | undefined;
    if (row) {
      const prepared = toPreparedSend(row);
      if (prepared.expiresAt <= now) {
        result = { status: "expired", prepared };
        return;
      }
      if (
        prepared.requestHash !== input.requestHash ||
        prepared.contentProtection !== input.contentProtection ||
        prepared.contentEnvelope !== input.contentEnvelope ||
        prepared.notificationPath !== notificationPath
      ) {
        result = { status: "conflict", prepared };
        return;
      }
      result = { status: "reused", prepared };
      return;
    }
    db.prepare(
      `INSERT INTO message_prepared_sends
        (auth_sub, route, idempotency_key, request_hash, content_protection,
         content_envelope, notification_path, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      authSub,
      input.route,
      input.idempotencyKey,
      input.requestHash,
      input.contentProtection,
      input.contentEnvelope,
      notificationPath,
      now,
      expiresAt,
    );
    result = {
      status: "reserved",
      prepared: {
        authSub,
        route: input.route,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        contentProtection: input.contentProtection,
        contentEnvelope: input.contentEnvelope,
        notificationPath,
        createdAt: now,
        expiresAt,
      },
    };
  });
  reserve();
  return result!;
}

export function getPreparedSend(
  authSub: string,
  route: string,
  idempotencyKey: string,
): PreparedSend | null {
  const row = getDb()
    .prepare(
      `SELECT auth_sub, route, idempotency_key, request_hash, content_protection,
              content_envelope, notification_path, created_at, expires_at
       FROM message_prepared_sends
       WHERE auth_sub = ? AND route = ? AND idempotency_key = ?`,
    )
    .get(authSub, route, idempotencyKey) as PreparedSendRow | undefined;
  return row ? toPreparedSend(row) : null;
}

/**
 * Opportunistic cleanup of prepared sends well beyond their service
 * idempotency/tombstone horizon. Rows expired inside the grace window are
 * retained so stale replays surface a regenerate-key conflict.
 */
export function purgeExpiredPreparedSends(
  nowSecondsValue: number = Math.floor(Date.now() / 1000),
): number {
  return getDb()
    .prepare("DELETE FROM message_prepared_sends WHERE expires_at <= ?")
    .run(nowSecondsValue - PREPARED_SEND_EXPIRED_RETENTION_SECONDS).changes;
}

/**
 * Validate a prepared envelope payload before caching/sending. Plaintext
 * envelopes are decrypted structurally by the caller; this helper just
 * returns the canonical envelope bound for prepared-send reservation.
 */
export function assertPreparedPayload(
  payload: MessageStructuredPayload,
): MessageStructuredPayload {
  return validateMessageStructuredPayload(payload);
}
