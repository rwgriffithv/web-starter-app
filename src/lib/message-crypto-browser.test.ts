import { describe, expect, it } from "vitest";
import {
  BrowserCryptoSupportError,
  assertE2eeSupport,
  createBrowserIdentity,
  createEncryptedBackup,
  createGroupKeyAndWraps,
  decryptE2eeEnvelope,
  deleteLocalIdentity,
  detectE2eeSupport,
  encryptE2eeEnvelope,
  generateGroupKey,
  generateRecoveryCode,
  isValidRecoveryCode,
  loadLocalIdentity,
  normalizeRecoveryCode,
  parsePrivateIdentity,
  randomBytes,
  reconstructPublicIdentity,
  restoreIdentityFromBackup,
  saveLocalIdentity,
  serializePrivateIdentity,
  unwrapGroupKey,
  verifyPublicIdentityDocument,
  verifyPublicIdentityJson,
  type BrowserIdentityStorage,
  type StoredLocalIdentity,
} from "./message-crypto-browser";
import {
  MESSAGE_E2EE_SUITE,
  MessageProtocolError,
  buildPlaintextEnvelope,
  encodeContentEnvelope,
  buildEncryptedEnvelopeBody,
  validateMessageStructuredPayload,
  writeCanonicalPayloadJson,
} from "./message-crypto-protocol";

const ROUTE = { sourceApp: "app", groupId: "group-1" };
const PAYLOAD = {
  kind: "demo_note" as const,
  subject: "Subject",
  body: "Body",
  actionUrl: "https://example.test/open",
  data: { nested: { b: 2, a: 1 } },
};

describe("browser crypto support and identity creation", () => {
  it("detects the supported WebCrypto suite and fails closed when unavailable", async () => {
    await expect(detectE2eeSupport()).resolves.toBe(true);
    await expect(assertE2eeSupport()).resolves.toBeUndefined();
    const unavailable = {
      subtle: {
        generateKey: async () => {
          throw new Error("unsupported");
        },
      },
      getRandomValues: (bytes: Uint8Array) => bytes,
    } as unknown as Crypto;
    await expect(detectE2eeSupport({ crypto: unavailable })).resolves.toBe(false);
    await expect(assertE2eeSupport({ crypto: unavailable })).rejects.toBeInstanceOf(
      BrowserCryptoSupportError,
    );
  });

  it("creates a self-signed identity whose public document verifies", async () => {
    const generated = await createBrowserIdentity();
    expect(generated.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(generated.publicDocument.suite).toBe(MESSAGE_E2EE_SUITE);
    expect(generated.privateIdentity.suite).toBe(MESSAGE_E2EE_SUITE);
    const verified = await verifyPublicIdentityJson(
      generated.publicIdentityJson,
      generated.fingerprint,
    );
    expect(verified).toMatchObject({
      fingerprint: generated.fingerprint,
      canonicalJson: generated.publicIdentityJson,
    });
    await expect(
      verifyPublicIdentityJson(generated.publicIdentityJson, "b".repeat(64)),
    ).rejects.toBeInstanceOf(MessageProtocolError);

    const parsed = parsePrivateIdentity(serializePrivateIdentity(generated.privateIdentity));
    expect(parsed).toEqual(generated.privateIdentity);
    await expect(reconstructPublicIdentity(parsed)).resolves.toMatchObject({
      fingerprint: generated.fingerprint,
      publicIdentityJson: generated.publicIdentityJson,
    });
  });

  it("rejects tampered public identity documents and malformed private identities", async () => {
    const generated = await createBrowserIdentity();
    const tampered = {
      ...generated.publicDocument,
      signature:
        (generated.publicDocument.signature.startsWith("A") ? "B" : "A") +
        generated.publicDocument.signature.slice(1),
    };
    await expect(verifyPublicIdentityDocument(tampered)).rejects.toBeInstanceOf(
      MessageProtocolError,
    );
    expect(() => parsePrivateIdentity("not-json")).toThrow(MessageProtocolError);
    expect(() =>
      parsePrivateIdentity(JSON.stringify({ ...generated.privateIdentity, extra: 1 })),
    ).toThrow(MessageProtocolError);
    expect(() =>
      parsePrivateIdentity(JSON.stringify({ ...generated.privateIdentity, suite: "other" })),
    ).toThrow(MessageProtocolError);
  });

  it("generates normalized 26-character recovery codes and rejects malformed codes", () => {
    const code = generateRecoveryCode();
    expect(code.replaceAll("-", "")).toHaveLength(26);
    expect(normalizeRecoveryCode(code)).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(isValidRecoveryCode(code)).toBe(true);
    expect(normalizeRecoveryCode(code.toLowerCase().replaceAll("-", " "))).toBe(
      normalizeRecoveryCode(code),
    );
    expect(normalizeRecoveryCode("ilO0")).toBe("1100");
    expect(isValidRecoveryCode("short")).toBe(false);
    expect(isValidRecoveryCode(code.slice(0, -1) + "Z")).toBe(true);
    expect(isValidRecoveryCode(code.slice(0, -1) + "U")).toBe(false);
    expect(isValidRecoveryCode(code.slice(0, -1) + "!")).toBe(false);
  });
});

describe("encrypted backup create and restore", () => {
  it("round-trips an identity through a PBKDF2-protected backup", async () => {
    const generated = await createBrowserIdentity();
    const recoveryCode = generateRecoveryCode();
    const salt = randomBytes(16);
    const nonce = randomBytes(12);
    const encrypted = await createEncryptedBackup({
      authSub: "sub-a",
      recoveryCode,
      identity: generated,
      salt,
      nonce,
    });
    expect(encrypted.metadata).toMatchObject({
      authSub: "sub-a",
      identityFingerprint: generated.fingerprint,
      kdf: "PBKDF2-SHA-256",
      kdfIterations: 600_000,
    });
    expect(encrypted.metadata.ciphertext).not.toContain("agreement");
    expect(JSON.stringify(encrypted.metadata)).not.toContain(generated.privateIdentity.agreementPrivateKey);

    const restored = await restoreIdentityFromBackup({
      authSub: "sub-a",
      backup: encrypted.metadata,
      recoveryCode,
      expectedPublicIdentityJson: generated.publicIdentityJson,
      expectedFingerprint: generated.fingerprint,
    });
    expect(restored).toMatchObject({
      fingerprint: generated.fingerprint,
      publicIdentityJson: generated.publicIdentityJson,
    });

    await expect(
      restoreIdentityFromBackup({
        authSub: "sub-a",
        backup: encrypted.metadata,
        recoveryCode: generateRecoveryCode(),
        expectedPublicIdentityJson: generated.publicIdentityJson,
      }),
    ).rejects.toMatchObject({ code: "invalid_backup" });
    await expect(
      restoreIdentityFromBackup({
        authSub: "sub-other",
        backup: encrypted.metadata,
        recoveryCode,
        expectedPublicIdentityJson: generated.publicIdentityJson,
      }),
    ).rejects.toMatchObject({ code: "invalid_backup" });
  });

  it("rejects a recovered identity that does not match the registered public identity", async () => {
    const generated = await createBrowserIdentity();
    const other = await createBrowserIdentity();
    const recoveryCode = generateRecoveryCode();
    const encrypted = await createEncryptedBackup({
      authSub: "sub-a",
      recoveryCode,
      identity: generated,
    });
    await expect(
      restoreIdentityFromBackup({
        authSub: "sub-a",
        backup: encrypted.metadata,
        recoveryCode,
        expectedPublicIdentityJson: other.publicIdentityJson,
      }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      restoreIdentityFromBackup({
        authSub: "sub-a",
        backup: encrypted.metadata,
        recoveryCode,
        expectedPublicIdentityJson: generated.publicIdentityJson,
        expectedFingerprint: "c".repeat(64),
      }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });

  it("validates backup iteration/salt/nonce bounds before encrypting", async () => {
    const generated = await createBrowserIdentity();
    const recoveryCode = generateRecoveryCode();
    for (const overrides of [
      { iterations: 599_999 },
      { iterations: 10_000_001 },
      { salt: new Uint8Array(15) },
      { salt: new Uint8Array(33) },
      { nonce: new Uint8Array(11) },
      { recoveryCode: "invalid" },
    ]) {
      await expect(
        createEncryptedBackup({
          authSub: "sub-a",
          recoveryCode,
          identity: generated,
          ...overrides,
        }),
      ).rejects.toBeInstanceOf(MessageProtocolError);
    }
  });
});

describe("group wraps and E2EE envelopes", () => {
  it("wraps one group key for every recipient and rejects wrong bindings", async () => {
    const alice = await createBrowserIdentity();
    const bob = await createBrowserIdentity();
    const groupKey = generateGroupKey();
    expect(groupKey).toHaveLength(32);
    const created = await createGroupKeyAndWraps({
      groupId: "group-1",
      creatorAuthSub: "sub-alice",
      recipients: [
        { recipientAuthSub: "sub-alice", publicIdentity: alice.publicIdentityJson },
        { recipientAuthSub: "sub-bob", publicIdentity: bob.publicDocument },
      ],
      groupKey,
    });
    expect(created.groupKey).toEqual(groupKey);
    expect(created.wraps).toHaveLength(2);
    expect(created.wraps[0]).toMatchObject({
      groupId: "group-1",
      recipientAuthSub: "sub-alice",
      createdByAuthSub: "sub-alice",
      suite: MESSAGE_E2EE_SUITE,
    });
    expect(await unwrapGroupKey(created.wraps[1]!, bob.privateIdentity)).toEqual(groupKey);
    await expect(unwrapGroupKey(created.wraps[0]!, bob.privateIdentity)).rejects.toMatchObject({
      code: "invalid_wrap",
    });
    await expect(
      unwrapGroupKey(
        { ...created.wraps[1]!, groupId: "group-2" },
        bob.privateIdentity,
      ),
    ).rejects.toMatchObject({ code: "invalid_wrap" });
    await expect(
      unwrapGroupKey(
        { ...created.wraps[1]!, recipientAuthSub: "sub-carol" },
        bob.privateIdentity,
      ),
    ).rejects.toMatchObject({ code: "invalid_wrap" });
  });

  it("rejects empty, duplicate, or invalid wrap recipient inputs", async () => {
    const alice = await createBrowserIdentity();
    await expect(
      createGroupKeyAndWraps({
        groupId: "group-1",
        creatorAuthSub: "sub-alice",
        recipients: [],
      }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      createGroupKeyAndWraps({
        groupId: "group-1",
        creatorAuthSub: "sub-alice",
        recipients: [
          { recipientAuthSub: "sub-alice", publicIdentity: alice.publicIdentityJson },
          { recipientAuthSub: "sub-alice", publicIdentity: alice.publicIdentityJson },
        ],
      }),
    ).rejects.toMatchObject({ code: "invalid_wrap" });
    await expect(
      createGroupKeyAndWraps({
        groupId: "group-1",
        creatorAuthSub: "sub-alice",
        recipients: [{ recipientAuthSub: "sub-alice", publicIdentity: "invalid" }],
      }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });

  it("round-trips E2EE envelopes and binds protection, sourceApp, groupId, and rootMessageId AAD", async () => {
    const key = generateGroupKey();
    const route = { ...ROUTE, rootMessageId: "root-1" };
    const envelope = await encryptE2eeEnvelope(PAYLOAD, key, route);
    expect(envelope).not.toContain("Subject");
    expect(await decryptE2eeEnvelope(envelope, key, route)).toEqual(
      validateMessageStructuredPayload(PAYLOAD),
    );
    await expect(
      decryptE2eeEnvelope(envelope, key, { ...route, rootMessageId: "root-2" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decryptE2eeEnvelope(envelope, key, { ...route, groupId: "group-2" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decryptE2eeEnvelope(envelope, key, { ...route, sourceApp: "other" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decryptE2eeEnvelope(envelope, generateGroupKey(), route),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });

  it("rejects invalid E2EE inputs before encrypt/decrypt", async () => {
    const key = generateGroupKey();
    await expect(
      encryptE2eeEnvelope({ ...PAYLOAD, extra: true } as never, key, ROUTE),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      encryptE2eeEnvelope(PAYLOAD, new Uint8Array(31), ROUTE),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    const plaintext = buildPlaintextEnvelope(PAYLOAD);
    await expect(decryptE2eeEnvelope(plaintext, key, ROUTE)).rejects.toMatchObject({
      code: "invalid_envelope",
    });
    const malformed = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "e2ee",
        suite: MESSAGE_E2EE_SUITE,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array([1, 2, 3]),
      }),
    );
    await expect(decryptE2eeEnvelope(malformed, key, ROUTE)).rejects.toBeInstanceOf(
      MessageProtocolError,
    );
    await expect(decryptE2eeEnvelope(malformed, new Uint8Array(31), ROUTE)).rejects.toBeInstanceOf(
      MessageProtocolError,
    );
  });

  it("uses canonical payload form when encrypting", async () => {
    const key = generateGroupKey();
    const envelope = await encryptE2eeEnvelope(PAYLOAD, key, ROUTE);
    const plaintext = await decryptE2eeEnvelope(envelope, key, ROUTE);
    expect(writeCanonicalPayloadJson(plaintext)).toContain('"a":1,"b":2');
  });
});

describe("browser local identity storage", () => {
  function memoryStorage(): BrowserIdentityStorage & { records: Map<string, StoredLocalIdentity> } {
    const records = new Map<string, StoredLocalIdentity>();
    return {
      records,
      async load(authSub) {
        return records.get(authSub) ?? null;
      },
      async save(record) {
        records.set(record.authSub, record);
      },
      async delete(authSub) {
        records.delete(authSub);
      },
    };
  }

  it("saves, verifies, loads, and deletes the local private identity", async () => {
    const storage = memoryStorage();
    const identity = await createBrowserIdentity();
    await saveLocalIdentity({ authSub: "sub-a", identity, savedAt: 1234 }, storage);
    expect(storage.records.get("sub-a")?.savedAt).toBe(1234);
    const loaded = await loadLocalIdentity("sub-a", storage);
    expect(loaded).toMatchObject({
      fingerprint: identity.fingerprint,
      publicIdentityJson: identity.publicIdentityJson,
      privateIdentity: identity.privateIdentity,
    });
    await deleteLocalIdentity("sub-a", storage);
    expect(await loadLocalIdentity("sub-a", storage)).toBeNull();
  });

  it("fails closed for corrupted or mismatched stored identities", async () => {
    const storage = memoryStorage();
    const identity = await createBrowserIdentity();
    const other = await createBrowserIdentity();
    await saveLocalIdentity({ authSub: "sub-a", identity }, storage);
    const stored = storage.records.get("sub-a")!;
    storage.records.set("sub-a", {
      ...stored,
      publicIdentityJson: other.publicIdentityJson,
    });
    expect(await loadLocalIdentity("sub-a", storage)).toBeNull();
    storage.records.set("sub-a", {
      ...stored,
      identityFingerprint: "bad",
    });
    expect(await loadLocalIdentity("sub-a", storage)).toBeNull();
    storage.records.set("sub-a", {
      ...stored,
      privateIdentity: { ...stored.privateIdentity, signingPublicKey: "bad" },
    });
    expect(await loadLocalIdentity("sub-a", storage)).toBeNull();
  });
});
