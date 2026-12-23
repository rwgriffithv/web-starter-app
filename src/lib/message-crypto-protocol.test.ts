import { describe, expect, it } from "vitest";
import {
  MESSAGE_ACTION_URL_MAX_BYTES,
  MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES,
  MESSAGE_BACKUP_CIPHERTEXT_MAX_CHARS,
  MESSAGE_BODY_MAX_BYTES,
  MESSAGE_DATA_MAX_BYTES,
  MESSAGE_E2EE_SUITE,
  MESSAGE_ENVELOPE_DECODED_MAX_BYTES,
  MESSAGE_ENVELOPE_ENCODED_MAX_CHARS,
  MESSAGE_MANAGED_SUITE,
  MESSAGE_NOTIFICATION_PATH_MAX_BYTES,
  MESSAGE_PAYLOAD_MAX_BYTES,
  MESSAGE_SOURCE_REF_MAX_BYTES,
  MESSAGE_SUBJECT_MAX_BYTES,
  MessageProtocolError,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  canonicalStringArray,
  decodeBase64UrlStrict,
  decodeContentEnvelope,
  encodeBase64Url,
  encodeContentEnvelope,
  encodePayloadAad,
  groupCreateRequestHash,
  hexToBytes,
  isMessageContentProtection,
  isValidActionUrl,
  isValidNotificationPath,
  isWellFormedUnicode,
  messageSendRequestHash,
  safeHttpActionUrl,
  sha256Hex,
  utf8ByteLength,
  utf8DecodeStrict,
  validateBackupMetadata,
  validateMessageStructuredPayload,
  validateNotificationPath,
  validatePublicIdentityDocument,
  validateWrapFields,
  writeBackupAadJson,
  writeCanonicalAadJson,
  writeCanonicalEnvelopeJson,
  writeCanonicalJsonValue,
  writeCanonicalPayloadJson,
  writeGroupCreateHashInput,
  writeIdentityUnsignedJson,
  writeMessageSendHashInput,
  writePublicIdentityJson,
  writeWrapAadJson,
  type MessageStructuredPayload,
} from "./message-crypto-protocol";

const BASE_PAYLOAD: MessageStructuredPayload = {
  kind: "demo_note",
  subject: "Hello",
  body: "World",
};

describe("message content protocol payloads", () => {
  it("pins fixed Preset A bounds and the protection/suite enum", () => {
    expect(MESSAGE_PAYLOAD_MAX_BYTES).toBe(65_536);
    expect(MESSAGE_SUBJECT_MAX_BYTES).toBe(200);
    expect(MESSAGE_BODY_MAX_BYTES).toBe(16_384);
    expect(MESSAGE_DATA_MAX_BYTES).toBe(16_384);
    expect(MESSAGE_ACTION_URL_MAX_BYTES).toBe(2_048);
    expect(MESSAGE_SOURCE_REF_MAX_BYTES).toBe(128);
    expect(MESSAGE_ENVELOPE_DECODED_MAX_BYTES).toBe(131_072);
    expect(MESSAGE_ENVELOPE_ENCODED_MAX_CHARS).toBe(174_763);
    expect(MESSAGE_E2EE_SUITE).toBe("bcs1-x25519-ed25519-aes256gcm-hkdf-sha256");
    expect(MESSAGE_MANAGED_SUITE).toBe("bcs1-aes256gcm");
    expect(["e2ee", "managed", "plaintext"].every(isMessageContentProtection)).toBe(true);
    expect(isMessageContentProtection("webapp")).toBe(false);
  });

  it("serializes canonical JSON with fixed key order, sorted data keys, and deterministic escapes", () => {
    const payload = validateMessageStructuredPayload({
      sourceRef: "ref/1",
      actionUrl: "https://example.test/a?b=1",
      data: { z: 1, a: { y: true, b: [3, { d: null, c: -0 }] } },
      body: "Line\nTab\tQuote\"Slash\\",
      subject: "É \u2028 <tag>",
      kind: "demo_note",
    });
    const json = writeCanonicalPayloadJson(payload);
    expect(json).toBe(
      '{"kind":"demo_note","subject":"É \u2028 <tag>","body":"Line\\nTab\\tQuote\\"Slash\\\\","data":{"a":{"b":[3,{"c":0,"d":null}],"y":true},"z":1},"actionUrl":"https://example.test/a?b=1","sourceRef":"ref/1"}',
    );
    expect(writeCanonicalPayloadJson(validateMessageStructuredPayload(JSON.parse(json)))).toBe(json);
  });

  it("omits optional fields when absent and rejects null or unknown fields", () => {
    const minimal = validateMessageStructuredPayload(BASE_PAYLOAD);
    expect(minimal).toEqual(BASE_PAYLOAD);
    expect(Object.keys(minimal)).toEqual(["kind", "subject", "body"]);
    expect(writeCanonicalPayloadJson(minimal)).toBe(
      '{"kind":"demo_note","subject":"Hello","body":"World"}',
    );
    for (const bad of [
      { ...BASE_PAYLOAD, data: null },
      { ...BASE_PAYLOAD, actionUrl: null },
      { ...BASE_PAYLOAD, sourceRef: null },
      { ...BASE_PAYLOAD, extra: true },
      null,
      [],
      "text",
    ]) {
      expect(() => validateMessageStructuredPayload(bad)).toThrowError(MessageProtocolError);
    }
  });

  it("validates kind, subject/body UTF-8 byte budgets, and surrogate safety", () => {
    expect(() => validateMessageStructuredPayload({ ...BASE_PAYLOAD, kind: "Bad" })).toThrow();
    expect(() => validateMessageStructuredPayload({ ...BASE_PAYLOAD, kind: "a".repeat(33) })).toThrow();
    expect(validateMessageStructuredPayload({ ...BASE_PAYLOAD, subject: "é".repeat(100) }).subject)
      .toBe("é".repeat(100));
    expect(() =>
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, subject: "é".repeat(100) + "x" }),
    ).toThrowError(/subject/);
    expect(() => validateMessageStructuredPayload({ ...BASE_PAYLOAD, body: "" })).toThrowError(/body/);
    expect(validateMessageStructuredPayload({ ...BASE_PAYLOAD, body: "x".repeat(MESSAGE_BODY_MAX_BYTES) }))
      .toBeTruthy();
    expect(() =>
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, body: "x".repeat(MESSAGE_BODY_MAX_BYTES + 1) }),
    ).toThrowError(/body/);
    expect(isWellFormedUnicode("ok 😀")).toBe(true);
    expect(isWellFormedUnicode("bad \ud800")).toBe(false);
    expect(isWellFormedUnicode("bad \udc00")).toBe(false);
    expect(utf8ByteLength("bad \ud800")).toBe(Number.POSITIVE_INFINITY);
    expect(toErrorCode(() => validateMessageStructuredPayload({ ...BASE_PAYLOAD, subject: "bad\ud800" })))
      .toBe("invalid_payload");
  });

  it("bounds canonical data JSON recursively", () => {
    const data = { a: "x".repeat(MESSAGE_DATA_MAX_BYTES) };
    expect(() => validateMessageStructuredPayload({ ...BASE_PAYLOAD, data })).toThrowError(
      expect.objectContaining({ code: "payload_too_large" }),
    );
    expect(() =>
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, data: { bad: undefined } }),
    ).toThrowError(MessageProtocolError);
    expect(() =>
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, data: { bad: Number.NaN } }),
    ).toThrowError(MessageProtocolError);
  });

  it("rejects payloads that exceed the total canonical 64 KiB budget", () => {
    // Each field is individually valid; together they exceed 65,536 bytes.
    const data = { blob: "x".repeat(MESSAGE_DATA_MAX_BYTES - 10) };
    const payload = {
      kind: "demo_note",
      subject: "s".repeat(MESSAGE_SUBJECT_MAX_BYTES),
      body: "b".repeat(MESSAGE_BODY_MAX_BYTES),
      data,
    };
    expect(() => validateMessageStructuredPayload(payload)).toThrowError(
      expect.objectContaining({ code: "payload_too_large" }),
    );
  });

  it("validates absolute credential-free http(s) action URLs", () => {
    expect(isValidActionUrl("https://example.test/path?q=1#frag")).toBe(true);
    expect(isValidActionUrl("http://localhost:3000/x")).toBe(true);
    for (const bad of [
      "",
      "/relative",
      "ftp://example.test/x",
      "https://user:pass@example.test/x",
      "https://example.test/has space",
      "https://example.test/\u0000",
      "https://example.test/" + "x".repeat(MESSAGE_ACTION_URL_MAX_BYTES),
    ]) {
      expect(isValidActionUrl(bad), bad.slice(0, 40)).toBe(false);
    }
    expect(safeHttpActionUrl("https://example.test/x")).toBe("https://example.test/x");
    expect(safeHttpActionUrl("javascript:alert(1)")).toBeNull();
  });

  it("validates sourceRef bounds and canonicalStringArray deduplicates in UTF-8 byte order", () => {
    expect(
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, sourceRef: "a".repeat(128) }).sourceRef,
    ).toHaveLength(128);
    expect(() =>
      validateMessageStructuredPayload({ ...BASE_PAYLOAD, sourceRef: "a".repeat(129) }),
    ).toThrowError(MessageProtocolError);
    expect(canonicalStringArray(["é", "z", "a", "z", "Z"])).toEqual(["Z", "a", "z", "é"]);
  });
});

describe("base64url and envelope wire validation", () => {
  it("round-trips canonical unpadded base64url and rejects noncanonical forms", () => {
    const bytes = new Uint8Array([0, 1, 251, 255]);
    const encoded = encodeBase64Url(bytes);
    expect(encoded).not.toContain("=");
    expect(decodeBase64UrlStrict(encoded, "invalid_envelope")).toEqual(bytes);
    for (const bad of ["AA==", "AA=", "A A", "AA\n", "_x", "AAAAA", "é"]) {
      expect(() => decodeBase64UrlStrict(bad, "invalid_envelope")).toThrowError(
        expect.objectContaining({ code: "invalid_envelope" }),
      );
    }
  });

  it("round-trips plaintext and encrypted envelopes canonically", () => {
    const plaintext = buildPlaintextEnvelope({
      ...BASE_PAYLOAD,
      actionUrl: "https://example.test/x",
    });
    const decodedPlain = decodeContentEnvelope(plaintext);
    expect(decodedPlain.body.protection).toBe("plaintext");
    expect(decodedPlain.body).toMatchObject({ v: 1, protection: "plaintext", payload: BASE_PAYLOAD });

    const encrypted = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "e2ee",
        suite: MESSAGE_E2EE_SUITE,
        nonce: new Uint8Array(12).fill(3),
        ciphertext: new Uint8Array(48).fill(7),
      }),
    );
    const decodedEncrypted = decodeContentEnvelope(encrypted);
    expect(decodedEncrypted.body).toMatchObject({
      v: 1,
      protection: "e2ee",
      suite: MESSAGE_E2EE_SUITE,
    });
    expect(decodedEncrypted.encodedBytes).toBe(encrypted.length);
  });

  it("rejects malformed, noncanonical, wrong-version, and oversized envelopes", () => {
    const canonical = buildPlaintextEnvelope(BASE_PAYLOAD);
    expect(decodeContentEnvelope(canonical).body.protection).toBe("plaintext");
    expect(() => decodeContentEnvelope("")).toThrowError(/required/);
    expect(() => decodeContentEnvelope("x".repeat(MESSAGE_ENVELOPE_ENCODED_MAX_CHARS + 1))).toThrowError(
      expect.objectContaining({ code: "envelope_too_large" }),
    );
    const noncanonical = encodeBase64Url(
      new TextEncoder().encode(
        '{"protection":"plaintext","v":1,"payload":{"kind":"demo_note","subject":"Hello","body":"World"}}',
      ),
    );
    expect(() => decodeContentEnvelope(noncanonical)).toThrowError(/not canonical/);
    const badVersion = encodeBase64Url(
      new TextEncoder().encode(
        '{"v":2,"protection":"plaintext","payload":{"kind":"demo_note","subject":"Hello","body":"World"}}',
      ),
    );
    expect(() => decodeContentEnvelope(badVersion)).toThrowError(/version/);
    expect(() =>
      encodeContentEnvelope({
        v: 1,
        protection: "managed",
        suite: MESSAGE_MANAGED_SUITE,
        nonce: new Uint8Array(11),
        ciphertext: new Uint8Array(1),
      } as never),
    ).toThrowError(MessageProtocolError);
    expect(writeCanonicalEnvelopeJson({ v: 1, protection: "plaintext", payload: BASE_PAYLOAD })).toBe(
      '{"v":1,"protection":"plaintext","payload":{"kind":"demo_note","subject":"Hello","body":"World"}}',
    );
  });

  it("rejects UTF-8 invalid bytes and lone surrogates when encoding", () => {
    expect(utf8DecodeStrict(new TextEncoder().encode("ok"))).toBe("ok");
    expect(() => utf8DecodeStrict(new Uint8Array([0xff]))).toThrowError(
      expect.objectContaining({ code: "invalid_envelope" }),
    );
    expect(() => writeCanonicalJsonValue("bad\ud800")).toThrowError(MessageProtocolError);
  });
});

describe("notification path and AAD recipes", () => {
  it("accepts only canonical relative paths without query, fragment, whitespace, or host", () => {
    expect(validateNotificationPath("/messages/conversations/g-1")).toBe(
      "/messages/conversations/g-1",
    );
    expect(isValidNotificationPath("/")).toBe(true);
    for (const bad of [
      "",
      "messages/x",
      "//evil.test/x",
      "/x?y=1",
      "/x#frag",
      "/x\\y",
      "/has space",
      "/bad\u0000",
      "/" + "a".repeat(MESSAGE_NOTIFICATION_PATH_MAX_BYTES),
      "https://example.test/x",
    ]) {
      expect(isValidNotificationPath(bad), bad).toBe(false);
    }
  });

  it("pins exact AAD JSON for message payload, backup, and wrap contexts", () => {
    expect(
      writeCanonicalAadJson({
        protection: "e2ee",
        suite: MESSAGE_E2EE_SUITE,
        sourceApp: "app",
        groupId: "g1",
        rootMessageId: "r1",
      }),
    ).toBe(
      '{"v":1,"protection":"e2ee","suite":"bcs1-x25519-ed25519-aes256gcm-hkdf-sha256","sourceApp":"app","groupId":"g1","rootMessageId":"r1"}',
    );
    expect(
      writeCanonicalAadJson({
        protection: "managed",
        suite: MESSAGE_MANAGED_SUITE,
        sourceApp: "app",
      }),
    ).toBe(
      '{"v":1,"protection":"managed","suite":"bcs1-aes256gcm","sourceApp":"app","groupId":"","rootMessageId":""}',
    );
    expect(
      new TextDecoder().decode(
        encodePayloadAad({
          protection: "e2ee",
          suite: MESSAGE_E2EE_SUITE,
          sourceApp: "app",
          groupId: "g1",
        }),
      ),
    ).toContain('"rootMessageId":""');
    expect(
      writeBackupAadJson({
        authSub: "sub-a",
        identityFingerprint: "a".repeat(64),
        suite: MESSAGE_E2EE_SUITE,
        kdf: "PBKDF2-SHA-256",
        kdfIterations: 600_000,
        salt: "c2FsdA",
      }),
    ).toBe(
      '{"v":1,"purpose":"backup","authSub":"sub-a","identityFingerprint":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","suite":"bcs1-x25519-ed25519-aes256gcm-hkdf-sha256","kdf":"PBKDF2-SHA-256","kdfIterations":600000,"salt":"c2FsdA"}',
    );
    expect(
      writeWrapAadJson({
        suite: MESSAGE_E2EE_SUITE,
        groupId: "g1",
        recipientAuthSub: "sub-a",
        recipientFingerprint: "b".repeat(64),
      }),
    ).toBe(
      '{"v":1,"purpose":"wrap","suite":"bcs1-x25519-ed25519-aes256gcm-hkdf-sha256","groupId":"g1","recipientAuthSub":"sub-a","recipientFingerprint":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}',
    );
  });
});

describe("identity, backup, wrap metadata, and hash inputs", () => {
  const key = encodeBase64Url(new Uint8Array(32).fill(1));
  const signature = encodeBase64Url(new Uint8Array(64).fill(2));
  const fingerprint = "a".repeat(64);

  it("validates canonical public identity and identity/backup/wrap bounds", () => {
    const document = validatePublicIdentityDocument({
      v: 1,
      suite: MESSAGE_E2EE_SUITE,
      agreementPublicKey: key,
      signingPublicKey: key,
      signature,
    });
    expect(writePublicIdentityJson(document)).toBe(
      `{"v":1,"suite":"${MESSAGE_E2EE_SUITE}","agreementPublicKey":"${key}","signingPublicKey":"${key}","signature":"${signature}"}`,
    );
    expect(() =>
      validatePublicIdentityDocument({
        v: 1,
        suite: MESSAGE_E2EE_SUITE,
        agreementPublicKey: key,
        signingPublicKey: key,
        signature,
        extra: true,
      }),
    ).toThrowError(/unknown/);
    expect(() =>
      validatePublicIdentityDocument({
        v: 1,
        suite: "bcs1-aes256gcm",
        agreementPublicKey: key,
        signingPublicKey: key,
        signature,
      }),
    ).toThrowError(/suite/);
    expect(writeIdentityUnsignedJson({
      suite: MESSAGE_E2EE_SUITE,
      agreementPublicKey: key,
      signingPublicKey: key,
    })).not.toContain("signature");

    const metadata = validateBackupMetadata({
      authSub: "sub-a",
      identityFingerprint: fingerprint,
      suite: MESSAGE_E2EE_SUITE,
      kdf: "PBKDF2-SHA-256",
      kdfIterations: 600_000,
      salt: encodeBase64Url(new Uint8Array(16)),
      nonce: encodeBase64Url(new Uint8Array(12)),
      ciphertext: encodeBase64Url(new Uint8Array(32)),
      version: 1,
    });
    expect(metadata.version).toBe(1);
    expect(MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES).toBe(4_096);
    expect(MESSAGE_BACKUP_CIPHERTEXT_MAX_CHARS).toBe(5_464);
    for (const overrides of [
      { kdfIterations: 599_999 },
      { kdfIterations: 10_000_001 },
      { salt: encodeBase64Url(new Uint8Array(15)) },
      { salt: encodeBase64Url(new Uint8Array(33)) },
      { nonce: encodeBase64Url(new Uint8Array(11)) },
      { ciphertext: encodeBase64Url(new Uint8Array(MESSAGE_BACKUP_CIPHERTEXT_MAX_BYTES + 1)) },
      { suite: MESSAGE_MANAGED_SUITE },
      { kdf: "scrypt" },
      { authSub: "has space" },
      { version: 0 },
      { extra: true },
    ]) {
      expect(() => validateBackupMetadata({ ...metadata, ...overrides })).toThrowError(
        MessageProtocolError,
      );
    }

    const wrap = validateWrapFields({
      groupId: "g1",
      recipientAuthSub: "sub-a",
      suite: MESSAGE_E2EE_SUITE,
      recipientFingerprint: fingerprint,
      ephemeralPublicKey: encodeBase64Url(new Uint8Array(32)),
      nonce: encodeBase64Url(new Uint8Array(12)),
      wrappedKey: encodeBase64Url(new Uint8Array(48)),
      createdByAuthSub: "sub-b",
    });
    expect(wrap.groupId).toBe("g1");
    for (const overrides of [
      { groupId: "" },
      { recipientAuthSub: "bad sub" },
      { recipientFingerprint: "A".repeat(64) },
      { ephemeralPublicKey: encodeBase64Url(new Uint8Array(31)) },
      { nonce: encodeBase64Url(new Uint8Array(13)) },
      { wrappedKey: encodeBase64Url(new Uint8Array(47)) },
      { createdByAuthSub: "bad sub" },
      { suite: MESSAGE_MANAGED_SUITE },
      { extra: true },
    ]) {
      expect(() => validateWrapFields({ ...wrap, ...overrides })).toThrowError(MessageProtocolError);
    }
  });

  it("hashes message sends over route metadata, canonical envelope, and notificationPath", async () => {
    const envelope = buildPlaintextEnvelope(BASE_PAYLOAD);
    const base = {
      sourceApp: "app",
      groupId: "g1",
      contentProtection: "plaintext" as const,
      contentEnvelope: envelope,
    };
    const absent = await messageSendRequestHash(base);
    const explicitNull = await messageSendRequestHash({ ...base, notificationPath: null });
    expect(explicitNull).toBe(absent);
    expect(absent).toMatch(/^[0-9a-f]{64}$/);
    expect(await messageSendRequestHash({ ...base, notificationPath: "/messages/x" })).not.toBe(
      absent,
    );
    expect(
      await messageSendRequestHash({ ...base, recipients: ["b", "a", "a"] }),
    ).toBe(await messageSendRequestHash({ ...base, recipients: ["a", "b"] }));
    expect(await messageSendRequestHash({ ...base, groupId: "g2" })).not.toBe(absent);
    expect(
      await messageSendRequestHash({ ...base, contentProtection: "managed" }),
    ).not.toBe(absent);
    expect(await messageSendRequestHash({ ...base, replyToMessageId: "m1" })).not.toBe(absent);
    const digest = await sha256Hex(envelope);
    expect(writeMessageSendHashInput(base, digest)).toBe(
      `{"sourceApp":"app","groupId":"g1","rootMessageId":null,"threadId":null,"replyToMessageId":null,"recipients":null,"audienceId":null,"contentProtection":"plaintext","envelopeSha256":"${digest}","notificationPath":null}`,
    );
    expect(() => writeMessageSendHashInput({ ...base, notificationPath: "/bad?x=1" }, digest)).toThrow(
      MessageProtocolError,
    );
    expect(() => writeMessageSendHashInput({ ...base, contentProtection: "webapp" as never }, digest))
      .toThrow(MessageProtocolError);
  });

  it("hashes group creates with canonical member ordering and bounded fields", async () => {
    const input = {
      sourceApp: "app",
      label: "team",
      kind: "room",
      displayName: "Team",
      contentProtection: "e2ee" as const,
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 25,
      initialMembers: ["sub-b", "sub-a"],
    };
    const json = writeGroupCreateHashInput(input);
    expect(json).toBe(
      '{"sourceApp":"app","label":"team","kind":"room","displayName":"Team","contentProtection":"e2ee","postPolicy":"members","memberVisibility":"members","memberLimit":25,"initialMembers":["sub-a","sub-b"]}',
    );
    expect(await groupCreateRequestHash(input)).toBe(
      await groupCreateRequestHash({
        ...input,
        initialMembers: ["sub-b", "sub-a", "sub-a"],
      }),
    );
    expect(hexToBytes("00ff10")).toEqual(new Uint8Array([0, 255, 16]));
    expect(() => hexToBytes("0")).toThrow(MessageProtocolError);
  });
});

function toErrorCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof MessageProtocolError ? error.code : "other";
  }
}
