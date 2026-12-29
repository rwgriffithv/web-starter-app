import { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createBrowserIdentity,
  createEncryptedBackup,
  createGroupKeyAndWraps,
  decryptE2eeEnvelope,
  detectE2eeSupport,
  encryptE2eeEnvelope,
  generateRecoveryCode,
  isValidRecoveryCode,
  loadLocalIdentity,
  normalizeRecoveryCode,
  restoreIdentityFromBackup,
  saveLocalIdentity,
  unwrapGroupKey,
  verifyPublicIdentityJson,
  type BrowserIdentityStorage,
  type BrowserCryptoOptions,
} from "./message-crypto-browser";

const options: BrowserCryptoOptions = { crypto: webcrypto as unknown as Crypto };

function memoryStorage(): BrowserIdentityStorage {
  const records = new Map<string, Parameters<BrowserIdentityStorage["save"]>[0]>();
  return {
    async load(authSub) {
      return records.get(authSub) ?? null;
    },
    async save(record) {
      records.set(record.authSub, record);
    },
  };
}

describe("browser message crypto", () => {
  it("detects the approved suite", async () => {
    await expect(detectE2eeSupport(options)).resolves.toBe(true);
  });

  it("normalizes recovery codes", () => {
    const code = generateRecoveryCode(options);
    expect(isValidRecoveryCode(code)).toBe(true);
    expect(normalizeRecoveryCode(code.toLowerCase()).length).toBe(26);
    expect(isValidRecoveryCode("short")).toBe(false);
  });

  it("creates, verifies, backs up, and restores an identity", async () => {
    const identity = await createBrowserIdentity(options);
    const verified = await verifyPublicIdentityJson(
      identity.publicIdentityJson,
      identity.fingerprint,
      options,
    );
    expect(verified.fingerprint).toBe(identity.fingerprint);
    const recoveryCode = generateRecoveryCode(options);
    const backup = await createEncryptedBackup(
      {
        authSub: "sub-1",
        recoveryCode,
        identity,
        iterations: 600_000,
      },
      options,
    );
    expect(backup.metadata.ciphertext.length).toBeGreaterThan(0);
    const restored = await restoreIdentityFromBackup(
      {
        authSub: "sub-1",
        backup: { ...backup.metadata, version: 1 },
        recoveryCode,
        expectedPublicIdentityJson: identity.publicIdentityJson,
        expectedFingerprint: identity.fingerprint,
      },
      options,
    );
    expect(restored.fingerprint).toBe(identity.fingerprint);
    expect(restored.publicIdentityJson).toBe(identity.publicIdentityJson);
    await expect(
      restoreIdentityFromBackup(
        {
          authSub: "other-sub",
          backup: { ...backup.metadata, version: 1 },
          recoveryCode,
          expectedPublicIdentityJson: identity.publicIdentityJson,
        },
        options,
      ),
    ).rejects.toMatchObject({ code: "invalid_backup" });
  });

  it("saves and reloads a local identity from storage", async () => {
    const identity = await createBrowserIdentity(options);
    const storage = memoryStorage();
    await saveLocalIdentity({ authSub: "sub-local", identity, savedAt: 123 }, storage);
    const loaded = await loadLocalIdentity("sub-local", storage);
    expect(loaded?.fingerprint).toBe(identity.fingerprint);
    expect(loaded?.publicIdentityJson).toBe(identity.publicIdentityJson);
  });

  it("wraps and unwraps a group key and encrypts E2EE messages", async () => {
    const sender = await createBrowserIdentity(options);
    const recipient = await createBrowserIdentity(options);
    const created = await createGroupKeyAndWraps(
      {
        groupId: "11111111-1111-4111-8111-111111111111",
        creatorAuthSub: "sender-sub",
        recipients: [
          { recipientAuthSub: "sender-sub", publicIdentity: sender.publicIdentityJson },
          { recipientAuthSub: "recipient-sub", publicIdentity: recipient.publicIdentityJson },
        ],
      },
      options,
    );
    expect(created.wraps).toHaveLength(2);
    const recipientWrap = created.wraps.find((wrap) => wrap.recipientAuthSub === "recipient-sub");
    expect(recipientWrap).toBeDefined();
    const unwrapped = await unwrapGroupKey(recipientWrap!, recipient.privateIdentity, options);
    expect(Array.from(unwrapped)).toEqual(Array.from(created.groupKey));

    const context = {
      sourceApp: "app",
      groupId: "11111111-1111-4111-8111-111111111111",
    };
    const payload = { kind: "note", subject: "Secret", body: "Encrypted body" };
    const envelope = await encryptE2eeEnvelope(payload, created.groupKey, context, options);
    const decrypted = await decryptE2eeEnvelope(envelope, unwrapped, context, options);
    expect(decrypted).toEqual(payload);
    await expect(
      decryptE2eeEnvelope(
        envelope,
        unwrapped,
        { ...context, groupId: "22222222-2222-4222-8222-222222222222" },
        options,
      ),
    ).rejects.toMatchObject({ code: "invalid_envelope" });
  });
});
