import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  forwardedClientIp: vi.fn(),
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, updateOwnProfile: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    putAddress: vi.fn(),
    deleteAddress: vi.fn(),
    getPreferences: vi.fn(),
    putPreferences: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return {
    ...actual,
    createCryptoIdentity: vi.fn(),
    createInitialCryptoBackup: vi.fn(),
    normalizePublicIdentityInput: vi.fn(),
    updateCryptoBackup: vi.fn(),
    resetCryptoIdentity: vi.fn(),
  };
});
vi.mock("@/lib/app-origin", () => ({ getAppOrigin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("./mute-candidates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./mute-candidates")>();
  return { ...actual, loadMuteCandidates: vi.fn() };
});

import { revalidatePath } from "next/cache";
import { getAppOrigin } from "@/lib/app-origin";
import { forwardedClientIp, getCurrentUser, getSessionToken } from "@/lib/auth";
import { AuthServiceError, updateOwnProfile } from "@/lib/auth-client";
import {
  MessageServiceError,
  deleteAddress,
  getPreferences,
  putAddress,
  putPreferences,
  type NotificationPreferences,
} from "@/lib/message-client";
import {
  MessageCryptoStoreError,
  createCryptoIdentity,
  createInitialCryptoBackup,
  normalizePublicIdentityInput,
  resetCryptoIdentity,
  updateCryptoBackup,
} from "@/lib/message-crypto-store";
import { makeAppUser, makeIdentity } from "@/test/message-fixtures";
import {
  ADDRESS_ERROR,
  AUTH_UNAVAILABLE_MESSAGE,
  DISPLAY_NAME_ERROR,
  EMAIL_DISABLED_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  NOT_FOUND_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  VERIFICATION_LINK_ERROR,
} from "../error-message";
import {
  addMuteAction,
  registerCryptoIdentityAction,
  removeAddressAction,
  removeMuteAction,
  resetCryptoIdentityAction,
  saveAddressAction,
  saveDisplayNameAction,
  savePreferencesAction,
  updateCryptoBackupAction,
} from "./actions";
import { loadMuteCandidates, type LoadedMuteCandidate } from "./mute-candidates";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockClientIp = vi.mocked(forwardedClientIp);
const mockUpdate = vi.mocked(updateOwnProfile);
const mockGetOrigin = vi.mocked(getAppOrigin);
const mockPutAddress = vi.mocked(putAddress);
const mockDeleteAddress = vi.mocked(deleteAddress);
const mockGetPrefs = vi.mocked(getPreferences);
const mockPutPrefs = vi.mocked(putPreferences);
const mockLoadCandidates = vi.mocked(loadMuteCandidates);
const mockNormalize = vi.mocked(normalizePublicIdentityInput);
const mockCreateIdentity = vi.mocked(createCryptoIdentity);
const mockCreateBackup = vi.mocked(createInitialCryptoBackup);
const mockUpdateBackup = vi.mocked(updateCryptoBackup);
const mockResetCrypto = vi.mocked(resetCryptoIdentity);
const mockRevalidate = vi.mocked(revalidatePath);

const FINGERPRINT = "a".repeat(64);
const preferences: NotificationPreferences = {
  direct: true,
  group: true,
  thread: true,
  mutedDirect: ["sub-direct"],
  mutedGroup: ["sub-group"],
  mutedThread: ["sub-thread"],
};

function formData(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

function candidate(index: number, authSub: string, label: string): LoadedMuteCandidate {
  return { index, authSub, label, username: label.toLowerCase() };
}

const candidates = {
  direct: [candidate(0, "sub-direct-new", "Direct New")],
  group: [candidate(0, "sub-group-new", "Group New")],
  thread: [candidate(0, "sub-thread-new", "Thread New")],
};

function backupFields(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    kdfIterations: "600000",
    salt: "salt-value",
    nonce: "nonce-value",
    ciphertext: "ciphertext-value",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockClientIp.mockResolvedValue("203.0.113.5");
  mockUpdate.mockResolvedValue(makeIdentity({ sub: "sub-viewer", name: "New Name" }));
  mockGetOrigin.mockReturnValue("https://app.example.com");
  mockPutAddress.mockResolvedValue({ success: true });
  mockDeleteAddress.mockResolvedValue({ success: true });
  mockGetPrefs.mockResolvedValue({ success: true, preferences });
  mockPutPrefs.mockResolvedValue({ success: true, preferences });
  mockLoadCandidates.mockResolvedValue(candidates);
  mockNormalize.mockReturnValue({
    document: {} as never,
    publicIdentityJson: '{"v":1}',
    fingerprint: FINGERPRINT,
    suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
  });
  mockCreateIdentity.mockReturnValue({ status: "created", identity: {} as never });
  mockCreateBackup.mockReturnValue({ status: "created", backup: {} as never });
  mockUpdateBackup.mockReturnValue({ status: "updated", backup: {} as never });
  mockResetCrypto.mockReturnValue({
    status: "reset",
    identity: {} as never,
    backup: {} as never,
    deletedWraps: 2,
  });
});

describe("message settings actions", () => {
  it("requires a signed-in session for every action", async () => {
    mockUser.mockResolvedValue(null);
    const unauthorized = { success: false, error: SESSION_EXPIRED_MESSAGE };
    expect(await saveDisplayNameAction(null, formData({ name: "Name" }))).toEqual(unauthorized);
    expect(await saveAddressAction(null, formData({ address: "a@b.test" }))).toEqual(unauthorized);
    expect(await removeAddressAction(null, formData({}))).toEqual(unauthorized);
    expect(
      await savePreferencesAction(null, formData({ preferencesPresent: "1" })),
    ).toEqual(unauthorized);
    expect(await addMuteAction(null, formData({ category: "direct", candidateIndex: "0" }))).toEqual(
      { ...unauthorized, code: undefined },
    );
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockPutAddress).not.toHaveBeenCalled();
    expect(mockPutPrefs).not.toHaveBeenCalled();
  });

  it("validates display names by trimmed UTF-8 bytes and updates with forwarded IP", async () => {
    for (const data of [
      formData({}),
      formData({ name: "   " }),
      formData({ name: ["a", "b"] }),
      formData({ name: "é".repeat(65) }),
      formData({ name: "😀".repeat(33) }),
    ]) {
      expect(await saveDisplayNameAction(null, data)).toEqual({
        success: false,
        error: DISPLAY_NAME_ERROR,
      });
    }
    expect(mockUpdate).not.toHaveBeenCalled();

    expect(
      await saveDisplayNameAction(null, formData({ name: `  ${"é".repeat(64)}  ` })),
    ).toEqual({ success: true, data: { name: "New Name" } });
    expect(mockUpdate).toHaveBeenCalledWith(
      "session-token",
      { name: "é".repeat(64) },
      { timeoutMs: 10_000, clientIp: "203.0.113.5" },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");

    mockClientIp.mockResolvedValue(undefined);
    await saveDisplayNameAction(null, formData({ name: "Name" }));
    expect(mockUpdate).toHaveBeenLastCalledWith(
      "session-token",
      { name: "Name" },
      { timeoutMs: 10_000 },
    );
  });

  it("maps auth profile errors without losing validation codes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [new AuthServiceError(400, "name_required"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(400, "name_too_long"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(400, "no_fields_provided"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(401, "session expired"), SESSION_EXPIRED_MESSAGE],
      [new AuthServiceError(429, "rate limited"), "Too many requests. Try again shortly."],
      [new AuthServiceError(503, "unavailable"), AUTH_UNAVAILABLE_MESSAGE],
    ];
    for (const [error, expected] of cases) {
      mockUpdate.mockRejectedValueOnce(error);
      expect(await saveDisplayNameAction(null, formData({ name: "Name" }))).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockRevalidate).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("validates and saves/removes notification addresses", async () => {
    for (const data of [
      formData({}),
      formData({ address: "" }),
      formData({ address: "ab" }),
      formData({ address: "a b@example.test" }),
      formData({ address: "a\nb@example.test" }),
      formData({ address: `${"a".repeat(250)}@x.test` }),
      formData({ address: ["a@example.test", "b@example.test"] }),
    ]) {
      expect(await saveAddressAction(null, data)).toEqual({
        success: false,
        error: ADDRESS_ERROR,
      });
    }
    expect(mockPutAddress).not.toHaveBeenCalled();
    expect(
      await saveAddressAction(null, formData({ address: "  peer@example.test  " })),
    ).toEqual({ success: true });
    expect(mockPutAddress).toHaveBeenCalledWith("session-token", {
      address: "peer@example.test",
      verificationUrl: "https://app.example.com/messages/settings/confirm",
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");

    mockGetOrigin.mockReturnValue(null);
    expect(await saveAddressAction(null, formData({ address: "peer@example.test" }))).toEqual({
      success: false,
      error: VERIFICATION_LINK_ERROR,
    });
    expect(await removeAddressAction(null, formData({}))).toEqual({ success: true });
    expect(mockDeleteAddress).toHaveBeenCalledWith("session-token");
  });

  it("maps address service failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [
        new MessageServiceError({ source: "message", status: 403, code: "email_disabled" }),
        EMAIL_DISABLED_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 30,
        }),
        "Too many requests. Try again in 30 seconds.",
      ],
      [
        new MessageServiceError({ source: "message", status: 400, code: "invalid_request" }),
        REQUEST_REJECTED_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 0, code: "timeout", timedOut: true }),
        MUTATION_TIMEOUT_MESSAGE,
      ],
    ];
    for (const [error, expected] of cases) {
      mockPutAddress.mockRejectedValueOnce(error);
      expect(await saveAddressAction(null, formData({ address: "peer@example.test" }))).toEqual({
        success: false,
        error: expected,
      });
    }
    mockDeleteAddress.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(await removeAddressAction(null, formData({}))).toEqual({
      success: false,
      error: NOT_FOUND_MESSAGE,
    });
    warn.mockRestore();
  });

  it("saves full six-field notification preferences with public mute candidates", async () => {
    expect(await savePreferencesAction(null, formData({}))).toEqual({
      success: false,
      error: REQUEST_REJECTED_MESSAGE,
    });
    expect(
      await savePreferencesAction(
        null,
        formData({ preferencesPresent: "1", direct: "true", group: "yes" }),
      ),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(mockPutPrefs).not.toHaveBeenCalled();

    const result = await savePreferencesAction(
      null,
      formData({ preferencesPresent: "1", direct: "true", thread: "true" }),
    );
    expect(mockPutPrefs).toHaveBeenCalledWith("session-token", {
      ...preferences,
      direct: true,
      group: false,
      thread: true,
    });
    expect(result).toMatchObject({
      success: true,
      message: "Notification preferences saved.",
      preferences,
      candidates: {
        direct: [{ index: 0, label: "Direct New", username: "direct new" }],
      },
    });
    expect(JSON.stringify(result)).not.toContain("sub-direct-new");
  });

  it("maps public candidate indices to auth subs for add and remove mutes", async () => {
    expect(
      await addMuteAction(null, formData({ category: "direct", candidateIndex: "99" })),
    ).toEqual({ success: false, error: "That sender is no longer available." });
    expect(
      await addMuteAction(null, formData({ category: "unknown", candidateIndex: "0" })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });

    const added = await addMuteAction(
      null,
      formData({ category: "group", candidateIndex: "0" }),
    );
    expect(mockPutPrefs).toHaveBeenCalledWith("session-token", {
      ...preferences,
      mutedGroup: ["sub-group", "sub-group-new"],
    });
    expect(added).toMatchObject({
      success: true,
      message: "Sender muted for this category.",
    });
    expect(JSON.stringify(added)).not.toContain("sub-group-new");

    mockGetPrefs.mockResolvedValueOnce({
      success: true,
      preferences: { ...preferences, mutedGroup: ["a", "b", "c"] },
    });
    await addMuteAction(null, formData({ category: "group", candidateIndex: "0" }));
    expect(mockPutPrefs).toHaveBeenLastCalledWith("session-token", {
      ...preferences,
      mutedGroup: ["a", "b", "c", "sub-group-new"],
    });

    mockGetPrefs.mockResolvedValueOnce({
      success: true,
      preferences: { ...preferences, mutedThread: Array.from({ length: 500 }, (_, i) => `sub-${i}`) },
    });
    expect(
      await addMuteAction(null, formData({ category: "thread", candidateIndex: "0" })),
    ).toEqual({ success: false, error: "The mute list is full (500 senders maximum)." });

    mockGetPrefs.mockResolvedValueOnce({ success: true, preferences });
    expect(
      await removeMuteAction(null, formData({ category: "direct", muteIndex: "9" })),
    ).toEqual({ success: false, error: "That muted sender is no longer present." });
    expect(
      await removeMuteAction(null, formData({ category: "direct", muteIndex: "0" })),
    ).toMatchObject({ success: true, message: "Sender unmuted for this category." });
    expect(mockPutPrefs).toHaveBeenLastCalledWith("session-token", {
      ...preferences,
      mutedDirect: [],
    });
  });

  it("registers identity and backup metadata and returns conflict codes", async () => {
    const base = {
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
      ...backupFields(),
    };
    expect(await registerCryptoIdentityAction(null, formData({}))).toMatchObject({
      success: false,
      code: "invalid",
    });
    expect(
      await registerCryptoIdentityAction(null, formData({ ...base, kdfIterations: "abc" })),
    ).toMatchObject({ success: false, code: "invalid" });

    expect(await registerCryptoIdentityAction(null, formData(base))).toEqual({
      success: true,
      message: "Encryption identity and backup saved.",
    });
    expect(mockNormalize).toHaveBeenCalledWith({
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
    });
    expect(mockCreateIdentity).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
    });
    expect(mockCreateBackup).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      identityFingerprint: FINGERPRINT,
      metadata: {
        kdf: "PBKDF2-SHA-256",
        kdfIterations: 600000,
        salt: "salt-value",
        nonce: "nonce-value",
        ciphertext: "ciphertext-value",
      },
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");

    mockCreateIdentity.mockReturnValueOnce({
      status: "conflict",
      identity: {
        authSub: "sub-viewer",
        publicIdentityJson: "different",
        fingerprint: "b".repeat(64),
        suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
        createdAt: 1,
      },
    });
    expect(await registerCryptoIdentityAction(null, formData(base))).toMatchObject({
      success: false,
      code: "identity_exists",
    });

    mockNormalize.mockImplementationOnce(() => {
      throw new MessageCryptoStoreError("invalid_input", "bad input");
    });
    expect(await registerCryptoIdentityAction(null, formData(base))).toMatchObject({
      success: false,
      code: "invalid",
    });
    mockCreateBackup.mockImplementationOnce(() => {
      throw new MessageCryptoStoreError("conflict", "conflict");
    });
    expect(await registerCryptoIdentityAction(null, formData(base))).toMatchObject({
      success: false,
      code: "conflict",
    });
  });

  it("updates and resets crypto identity backups with CAS parsing", async () => {
    const backup = {
      expectedBackupVersion: "2",
      fingerprint: FINGERPRINT,
      ...backupFields(),
    };
    expect(await updateCryptoBackupAction(null, formData({ ...backup, expectedBackupVersion: "0" }))).toMatchObject({
      success: false,
      code: "invalid",
    });
    expect(await updateCryptoBackupAction(null, formData(backup))).toEqual({
      success: true,
      message: "Encrypted backup updated.",
    });
    expect(mockUpdateBackup).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      expectedVersion: 2,
      identityFingerprint: FINGERPRINT,
      metadata: {
        kdf: "PBKDF2-SHA-256",
        kdfIterations: 600000,
        salt: "salt-value",
        nonce: "nonce-value",
        ciphertext: "ciphertext-value",
      },
    });
    mockUpdateBackup.mockReturnValueOnce({ status: "conflict", backup: null });
    expect(await updateCryptoBackupAction(null, formData(backup))).toMatchObject({
      success: false,
      code: "conflict",
    });

    const resetBase = {
      confirmReset: "RESET",
      expectedFingerprint: FINGERPRINT,
      expectedBackupVersion: "2",
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
      ...backupFields(),
    };
    expect(
      await resetCryptoIdentityAction(null, formData({ ...resetBase, confirmReset: "no" })),
    ).toEqual({
      success: false,
      code: "invalid",
      error: "Confirm the identity reset by typing RESET.",
    });
    const reset = await resetCryptoIdentityAction(null, formData(resetBase));
    expect(reset).toMatchObject({ success: true });
    expect(reset.message).toContain("Encryption identity reset");
    expect(mockResetCrypto).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      expectedFingerprint: FINGERPRINT,
      expectedBackupVersion: 2,
      publicIdentityJson: '{"v":1}',
      fingerprint: FINGERPRINT,
      metadata: {
        kdf: "PBKDF2-SHA-256",
        kdfIterations: 600000,
        salt: "salt-value",
        nonce: "nonce-value",
        ciphertext: "ciphertext-value",
      },
    });
    mockResetCrypto.mockReturnValueOnce({ status: "conflict", currentFingerprint: null, currentBackupVersion: null });
    expect(await resetCryptoIdentityAction(null, formData(resetBase))).toMatchObject({
      success: false,
      code: "conflict",
    });
  });
});
