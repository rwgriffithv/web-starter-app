"use server";

import { revalidatePath } from "next/cache";
import { getAppOrigin } from "@/lib/app-origin";
import { forwardedClientIp, getCurrentUser, getSessionToken } from "@/lib/auth";
import { updateOwnProfile } from "@/lib/auth-client";
import {
  deleteAddress,
  getPreferences,
  normalizeAuthError,
  putAddress,
  putPreferences,
  type NotificationPreferences,
} from "@/lib/message-client";
import { canonicalStringArray } from "@/lib/message-crypto-protocol";
import {
  MessageCryptoStoreError,
  createCryptoIdentity,
  createInitialCryptoBackup,
  normalizePublicIdentityInput,
  resetCryptoIdentity,
  updateCryptoBackup,
  type BackupWriteInput,
} from "@/lib/message-crypto-store";
import {
  ADDRESS_ERROR,
  DISPLAY_NAME_ERROR,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  VERIFICATION_LINK_ERROR,
  actionFailure,
} from "../error-message";
import {
  loadMuteCandidates,
  publicMuteCandidates,
  type MuteCandidateView,
  type MuteCategory,
} from "./mute-candidates";

export interface SettingsActionState {
  success: boolean;
  error?: string;
  message?: string;
}

export interface DisplayNameActionState {
  success: boolean;
  error?: string;
  data?: { name: string };
}

export interface PreferencesActionState {
  success: boolean;
  error?: string;
  message?: string;
  preferences?: NotificationPreferences;
  candidates?: Record<MuteCategory, MuteCandidateView[]>;
}

export interface CryptoActionState {
  success: boolean;
  error?: string;
  message?: string;
  code?: "conflict" | "identity_exists" | "backup_exists" | "invalid";
}

const DISPLAY_NAME_TIMEOUT_MS = 10_000;
const CRYPTO_CONFLICT_MESSAGE =
  "Your encryption identity or backup changed on another device or tab. Reload and verify before retrying.";
const CRYPTO_IDENTITY_EXISTS_MESSAGE =
  "An encryption identity is already registered for this account. Reload to verify it, restore from backup, or confirm an identity reset.";
const CRYPTO_BACKUP_EXISTS_MESSAGE =
  "An encrypted backup already exists for this account. Restore with its recovery code or confirm an identity reset.";
const CRYPTO_BAD_INPUT_MESSAGE = "The encryption request could not be validated.";

function singleString(formData: FormData, name: string): string | null {
  const values = formData.getAll(name);
  if (values.length !== 1) return null;
  const value = values[0];
  return typeof value === "string" ? value : null;
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

async function requireSession(): Promise<
  | { ok: true; token: string; user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> }
  | { ok: false; error: string }
> {
  const user = await getCurrentUser();
  const token = await getSessionToken();
  if (!user || !token) {
    return { ok: false, error: SESSION_EXPIRED_MESSAGE };
  }
  return { ok: true, token, user };
}

export async function saveDisplayNameAction(
  _prevState: DisplayNameActionState | null,
  formData: FormData,
): Promise<DisplayNameActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  const raw = singleString(formData, "name");
  if (raw === null) {
    return { success: false, error: DISPLAY_NAME_ERROR };
  }
  const name = raw.trim();
  const bytes = utf8ByteLength(name);
  if (bytes < 1 || bytes > 128) {
    return { success: false, error: DISPLAY_NAME_ERROR };
  }

  const clientIp = await forwardedClientIp();
  const options =
    clientIp === undefined
      ? { timeoutMs: DISPLAY_NAME_TIMEOUT_MS }
      : { timeoutMs: DISPLAY_NAME_TIMEOUT_MS, clientIp };
  try {
    const updated = await updateOwnProfile(session.token, { name }, options);
    revalidatePath("/messages", "layout");
    return { success: true, data: { name: updated.name } };
  } catch (error) {
    const normalized = normalizeAuthError(error, "profile");
    return actionFailure("display name update", normalized);
  }
}

function normalizeAddress(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  if (/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(trimmed)) return null;
  const bytes = utf8ByteLength(trimmed);
  if (bytes < 3 || bytes > 254) return null;
  return trimmed;
}

export async function saveAddressAction(
  _prevState: SettingsActionState | null,
  formData: FormData,
): Promise<SettingsActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  const address = normalizeAddress(singleString(formData, "address"));
  if (address === null) {
    return { success: false, error: ADDRESS_ERROR };
  }
  const origin = getAppOrigin();
  if (origin === null) {
    return { success: false, error: VERIFICATION_LINK_ERROR };
  }

  try {
    await putAddress(session.token, {
      address,
      verificationUrl: `${origin}/messages/settings/confirm`,
    });
  } catch (error) {
    return actionFailure("notification address update", error, "settings");
  }
  revalidatePath("/messages/settings");
  revalidatePath("/messages/new");
  return { success: true };
}

export async function removeAddressAction(
  _prevState: SettingsActionState | null,
  _formData: FormData,
): Promise<SettingsActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };

  try {
    await deleteAddress(session.token);
  } catch (error) {
    return actionFailure("notification address removal", error, "settings");
  }
  revalidatePath("/messages/settings");
  revalidatePath("/messages/new");
  return { success: true };
}

function parseToggle(formData: FormData, name: "direct" | "group" | "thread"): boolean | null {
  const values = formData.getAll(name);
  if (values.length === 0) return false;
  if (values.length !== 1 || values[0] !== "true") return null;
  return true;
}

function parseCategory(formData: FormData): MuteCategory | null {
  const raw = singleString(formData, "category");
  return raw === "direct" || raw === "group" || raw === "thread" ? raw : null;
}

function parseIndex(formData: FormData, name: string): number | null {
  const raw = singleString(formData, name);
  if (raw === null || !/^(?:0|[1-9][0-9]{0,5})$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function muteKey(category: MuteCategory): "mutedDirect" | "mutedGroup" | "mutedThread" {
  return category === "direct"
    ? "mutedDirect"
    : category === "group"
      ? "mutedGroup"
      : "mutedThread";
}

async function preferencesPayload(
  token: string,
  user: { sub: string; username: string },
): Promise<{ preferences: NotificationPreferences; candidates: Record<MuteCategory, MuteCandidateView[]> }> {
  const current = (await getPreferences(token)).preferences;
  const loaded = await loadMuteCandidates(token, { sub: user.sub, username: user.username });
  return {
    preferences: current,
    candidates: {
      direct: publicMuteCandidates(loaded.direct),
      group: publicMuteCandidates(loaded.group),
      thread: publicMuteCandidates(loaded.thread),
    },
  };
}

export async function savePreferencesAction(
  _prevState: PreferencesActionState | null,
  formData: FormData,
): Promise<PreferencesActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };
  if (singleString(formData, "preferencesPresent") !== "1") {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  const direct = parseToggle(formData, "direct");
  const group = parseToggle(formData, "group");
  const thread = parseToggle(formData, "thread");
  if (direct === null || group === null || thread === null) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  try {
    const payload = await preferencesPayload(session.token, session.user);
    const next: NotificationPreferences = {
      ...payload.preferences,
      direct,
      group,
      thread,
    };
    const result = await putPreferences(session.token, next);
    revalidatePath("/messages/settings");
    return {
      success: true,
      message: "Notification preferences saved.",
      preferences: result.preferences,
      candidates: payload.candidates,
    };
  } catch (error) {
    return actionFailure("notification preferences update", error, "settings");
  }
}

export async function addMuteAction(
  _prevState: PreferencesActionState | null,
  formData: FormData,
): Promise<PreferencesActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };
  const category = parseCategory(formData);
  const candidateIndex = parseIndex(formData, "candidateIndex");
  if (category === null || candidateIndex === null) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  try {
    const payload = await preferencesPayload(session.token, session.user);
    // Re-load internal candidates to map the public index back to a visible sender.
    const loaded = await loadMuteCandidates(session.token, {
      sub: session.user.sub,
      username: session.user.username,
    });
    const candidate = loaded[category][candidateIndex];
    if (candidate === undefined) {
      return { success: false, error: "That sender is no longer available." };
    }
    const key = muteKey(category);
    const current = payload.preferences[key];
    if (current.length >= 500 && !current.includes(candidate.authSub)) {
      return { success: false, error: "The mute list is full (500 senders maximum)." };
    }
    const next: NotificationPreferences = {
      ...payload.preferences,
      [key]: canonicalStringArray([...current, candidate.authSub]),
    };
    const result = await putPreferences(session.token, next);
    revalidatePath("/messages/settings");
    return {
      success: true,
      message: "Sender muted for this category.",
      preferences: result.preferences,
      candidates: {
        direct: publicMuteCandidates(loaded.direct),
        group: publicMuteCandidates(loaded.group),
        thread: publicMuteCandidates(loaded.thread),
      },
    };
  } catch (error) {
    return actionFailure("notification mute update", error, "settings");
  }
}

export async function removeMuteAction(
  _prevState: PreferencesActionState | null,
  formData: FormData,
): Promise<PreferencesActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, error: session.error };
  const category = parseCategory(formData);
  const muteIndex = parseIndex(formData, "muteIndex");
  if (category === null || muteIndex === null) {
    return { success: false, error: REQUEST_REJECTED_MESSAGE };
  }
  try {
    const payload = await preferencesPayload(session.token, session.user);
    const key = muteKey(category);
    const current = payload.preferences[key];
    if (muteIndex >= current.length) {
      return { success: false, error: "That muted sender is no longer present." };
    }
    const next: NotificationPreferences = {
      ...payload.preferences,
      [key]: current.filter((_, index) => index !== muteIndex),
    };
    const result = await putPreferences(session.token, next);
    revalidatePath("/messages/settings");
    return {
      success: true,
      message: "Sender unmuted for this category.",
      preferences: result.preferences,
      candidates: payload.candidates,
    };
  } catch (error) {
    return actionFailure("notification mute removal", error, "settings");
  }
}

function parseBackupMetadata(
  formData: FormData,
): { ok: true; metadata: BackupWriteInput["metadata"] } | { ok: false } {
  const kdfIterationsRaw = singleString(formData, "kdfIterations");
  const salt = singleString(formData, "salt");
  const nonce = singleString(formData, "nonce");
  const ciphertext = singleString(formData, "ciphertext");
  if (
    kdfIterationsRaw === null ||
    !/^(?:[1-9][0-9]{5,7})$/.test(kdfIterationsRaw) ||
    salt === null ||
    nonce === null ||
    ciphertext === null
  ) {
    return { ok: false };
  }
  const kdfIterations = Number.parseInt(kdfIterationsRaw, 10);
  return {
    ok: true,
    metadata: {
      kdf: "PBKDF2-SHA-256" as const,
      kdfIterations,
      salt,
      nonce,
      ciphertext,
    },
  };
}

function cryptoFailure(error: unknown): CryptoActionState {
  if (error instanceof MessageCryptoStoreError || error instanceof Error) {
    if (error.message === "idempotency_conflict" || error.message.includes("conflict")) {
      return { success: false, code: "conflict", error: CRYPTO_CONFLICT_MESSAGE };
    }
  }
  return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
}

function parseExpectedFingerprint(formData: FormData): string | null {
  const raw = singleString(formData, "expectedFingerprint");
  return raw !== null && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

function parseExpectedVersion(formData: FormData): number | null {
  const raw = singleString(formData, "expectedBackupVersion");
  if (raw === null || !/^[1-9][0-9]{0,9}$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

export async function registerCryptoIdentityAction(
  _prevState: CryptoActionState | null,
  formData: FormData,
): Promise<CryptoActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, code: "invalid", error: session.error };
  const publicIdentityJson = singleString(formData, "publicIdentityJson");
  const fingerprint = singleString(formData, "fingerprint");
  const parsedBackup = parseBackupMetadata(formData);
  if (
    publicIdentityJson === null ||
    fingerprint === null ||
    !/^[0-9a-f]{64}$/.test(fingerprint) ||
    !parsedBackup.ok
  ) {
    return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
  }
  try {
    const normalized = normalizePublicIdentityInput({ publicIdentityJson, fingerprint });
    const identityResult = createCryptoIdentity({
      authSub: session.user.sub,
      publicIdentityJson: normalized.publicIdentityJson,
      fingerprint: normalized.fingerprint,
    });
    if (
      identityResult.status === "conflict" &&
      (identityResult.identity.fingerprint !== normalized.fingerprint ||
        identityResult.identity.publicIdentityJson !== normalized.publicIdentityJson)
    ) {
      return { success: false, code: "identity_exists", error: CRYPTO_IDENTITY_EXISTS_MESSAGE };
    }
    const backupResult = createInitialCryptoBackup({
      authSub: session.user.sub,
      identityFingerprint: normalized.fingerprint,
      metadata: parsedBackup.metadata,
    });
    if (backupResult.status === "conflict") {
      const existing = backupResult.backup;
      if (
        existing.identityFingerprint === normalized.fingerprint &&
        existing.kdf === parsedBackup.metadata.kdf &&
        existing.kdfIterations === parsedBackup.metadata.kdfIterations &&
        existing.salt === parsedBackup.metadata.salt &&
        existing.nonce === parsedBackup.metadata.nonce &&
        existing.ciphertext === parsedBackup.metadata.ciphertext
      ) {
        revalidatePath("/messages/settings");
        return { success: true, message: "Encryption identity and backup saved." };
      }
      return { success: false, code: "backup_exists", error: CRYPTO_BACKUP_EXISTS_MESSAGE };
    }
    if (backupResult.status === "identity_missing" || backupResult.status === "fingerprint_mismatch") {
      return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
    }
    revalidatePath("/messages/settings");
    return { success: true, message: "Encryption identity and backup saved." };
  } catch (error) {
    return cryptoFailure(error);
  }
}

export async function updateCryptoBackupAction(
  _prevState: CryptoActionState | null,
  formData: FormData,
): Promise<CryptoActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, code: "invalid", error: session.error };
  const expectedVersion = parseExpectedVersion(formData);
  const fingerprint = singleString(formData, "fingerprint");
  const parsedBackup = parseBackupMetadata(formData);
  if (
    expectedVersion === null ||
    fingerprint === null ||
    !/^[0-9a-f]{64}$/.test(fingerprint) ||
    !parsedBackup.ok
  ) {
    return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
  }
  try {
    const result = updateCryptoBackup({
      authSub: session.user.sub,
      expectedVersion,
      identityFingerprint: fingerprint,
      metadata: parsedBackup.metadata,
    });
    if (result.status === "conflict") {
      return { success: false, code: "conflict", error: CRYPTO_CONFLICT_MESSAGE };
    }
    if (result.status === "identity_missing" || result.status === "fingerprint_mismatch") {
      return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
    }
    revalidatePath("/messages/settings");
    return { success: true, message: "Encrypted backup updated." };
  } catch (error) {
    return cryptoFailure(error);
  }
}

export async function resetCryptoIdentityAction(
  _prevState: CryptoActionState | null,
  formData: FormData,
): Promise<CryptoActionState> {
  const session = await requireSession();
  if (!session.ok) return { success: false, code: "invalid", error: session.error };
  if (singleString(formData, "confirmReset") !== "RESET") {
    return {
      success: false,
      code: "invalid",
      error: "Confirm the identity reset by typing RESET.",
    };
  }
  const expectedFingerprint = parseExpectedFingerprint(formData);
  const expectedBackupVersion = parseExpectedVersion(formData);
  const publicIdentityJson = singleString(formData, "publicIdentityJson");
  const fingerprint = singleString(formData, "fingerprint");
  const parsedBackup = parseBackupMetadata(formData);
  if (
    expectedFingerprint === null ||
    expectedBackupVersion === null ||
    publicIdentityJson === null ||
    fingerprint === null ||
    !/^[0-9a-f]{64}$/.test(fingerprint) ||
    !parsedBackup.ok
  ) {
    return { success: false, code: "invalid", error: CRYPTO_BAD_INPUT_MESSAGE };
  }
  try {
    const result = resetCryptoIdentity({
      authSub: session.user.sub,
      expectedFingerprint,
      expectedBackupVersion,
      publicIdentityJson,
      fingerprint,
      metadata: parsedBackup.metadata,
    });
    if (result.status === "conflict") {
      return { success: false, code: "conflict", error: CRYPTO_CONFLICT_MESSAGE };
    }
    revalidatePath("/messages/settings");
    return {
      success: true,
      message:
        "Encryption identity reset. Old encrypted content is no longer readable by this identity; start a new encrypted conversation.",
    };
  } catch (error) {
    return cryptoFailure(error);
  }
}
