import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MessageContentKeyError,
  decodePlaintextEnvelope,
  decryptManagedEnvelope,
  encryptManagedEnvelope,
  encryptPlaintextEnvelope,
  isMessageContentKeyConfigured,
  loadMessageContentKey,
  readServerReadableEnvelope,
} from "./message-content-crypto";
import {
  MESSAGE_E2EE_SUITE,
  MESSAGE_MANAGED_SUITE,
  MessageProtocolError,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  decodeBase64UrlStrict,
  encodeContentEnvelope,
} from "./message-crypto-protocol";

const KEY_HEX = "0123456789abcdef".repeat(4);
const ROUTE = { sourceApp: "app", groupId: "group-1" };
const PAYLOAD = {
  kind: "demo_note" as const,
  subject: "Managed subject",
  body: "Managed body",
  actionUrl: "https://example.test/open",
  data: { nested: { b: 2, a: 1 } },
};

let previousKey: string | undefined;

beforeEach(() => {
  previousKey = process.env.MESSAGE_CONTENT_KEY;
  process.env.MESSAGE_CONTENT_KEY = KEY_HEX;
});

afterEach(() => {
  if (previousKey === undefined) delete process.env.MESSAGE_CONTENT_KEY;
  else process.env.MESSAGE_CONTENT_KEY = previousKey;
});

describe("MESSAGE_CONTENT_KEY loader", () => {
  it("loads exactly 64 lowercase hex characters as 32 bytes", () => {
    const key = loadMessageContentKey();
    expect(key).toHaveLength(32);
    expect(key[0]).toBe(0x01);
    expect(key[31]).toBe(0xef);
    expect(isMessageContentKeyConfigured()).toBe(true);
  });

  it("fails closed for missing, short, uppercase, or non-hex keys", () => {
    for (const bad of ["", "abc", KEY_HEX.toUpperCase(), "g".repeat(64), KEY_HEX + "00"]) {
      process.env.MESSAGE_CONTENT_KEY = bad;
      expect(() => loadMessageContentKey()).toThrow(MessageContentKeyError);
      expect(isMessageContentKeyConfigured()).toBe(false);
    }
    delete process.env.MESSAGE_CONTENT_KEY;
    expect(() => loadMessageContentKey()).toThrow(MessageContentKeyError);
  });
});

describe("managed and plaintext envelope crypto", () => {
  it("round-trips managed envelopes with AAD route binding", async () => {
    const envelope = await encryptManagedEnvelope(PAYLOAD, ROUTE);
    expect(envelope).not.toContain("Managed subject");
    expect(envelope).not.toContain("example.test");
    expect(await decryptManagedEnvelope(envelope, ROUTE)).toEqual(PAYLOAD);
    await expect(
      decryptManagedEnvelope(envelope, { ...ROUTE, groupId: "group-2" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decryptManagedEnvelope(envelope, { ...ROUTE, rootMessageId: "root-1" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decryptManagedEnvelope(envelope, { ...ROUTE, sourceApp: "other" }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });

  it("fails closed when the key changes or the ciphertext is tampered", async () => {
    const envelope = await encryptManagedEnvelope(PAYLOAD, ROUTE);
    process.env.MESSAGE_CONTENT_KEY = "f".repeat(64);
    await expect(decryptManagedEnvelope(envelope, ROUTE)).rejects.toBeInstanceOf(
      MessageProtocolError,
    );
    process.env.MESSAGE_CONTENT_KEY = KEY_HEX;
    const parsed = JSON.parse(
      new TextDecoder().decode(decodeBase64UrlStrict(envelope)),
    ) as { ciphertext: string; nonce: string; protection: string; suite: string; v: number };
    const ciphertext = decodeBase64UrlStrict(parsed.ciphertext);
    ciphertext[0] = ciphertext[0]! ^ 1;
    const tampered = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "managed",
        suite: MESSAGE_MANAGED_SUITE,
        nonce: decodeBase64UrlStrict(parsed.nonce),
        ciphertext,
      }),
    );
    expect(tampered).not.toBe(envelope);
    await expect(decryptManagedEnvelope(tampered, ROUTE)).rejects.toBeInstanceOf(
      MessageProtocolError,
    );
  });

  it("rejects mismatched protections, suites, and malformed managed input", async () => {
    const plaintext = encryptPlaintextEnvelope(PAYLOAD);
    await expect(decryptManagedEnvelope(plaintext, ROUTE)).rejects.toMatchObject({
      code: "invalid_envelope",
    });
    const wrongSuite = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "managed",
        suite: MESSAGE_E2EE_SUITE,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array(16),
      }),
    );
    await expect(decryptManagedEnvelope(wrongSuite, ROUTE)).rejects.toMatchObject({
      code: "invalid_envelope",
    });
    await expect(
      encryptManagedEnvelope({ ...PAYLOAD, body: "" }, ROUTE),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });

  it("round-trips plaintext envelopes and rejects wrong protection during decode", () => {
    const envelope = encryptPlaintextEnvelope(PAYLOAD);
    expect(decodePlaintextEnvelope(envelope)).toEqual(PAYLOAD);
    expect(() => encryptPlaintextEnvelope({ ...PAYLOAD, extra: true } as never)).toThrow(
      MessageProtocolError,
    );
    const managedShape = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "managed",
        suite: MESSAGE_MANAGED_SUITE,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array(16),
      }),
    );
    expect(() => decodePlaintextEnvelope(managedShape)).toThrowError(/plaintext/);
  });

  it("reads plaintext and managed server content while keeping E2EE opaque", async () => {
    const plaintext = encryptPlaintextEnvelope(PAYLOAD);
    await expect(readServerReadableEnvelope(plaintext, ROUTE)).resolves.toEqual({
      protection: "plaintext",
      payload: PAYLOAD,
    });
    const managed = await encryptManagedEnvelope(PAYLOAD, ROUTE);
    await expect(readServerReadableEnvelope(managed, ROUTE)).resolves.toEqual({
      protection: "managed",
      payload: PAYLOAD,
    });
    const e2ee = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "e2ee",
        suite: MESSAGE_E2EE_SUITE,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array([1, 2, 3]),
      }),
    );
    await expect(readServerReadableEnvelope(e2ee, ROUTE)).resolves.toEqual({
      protection: "e2ee",
      payload: null,
    });
    await expect(
      readServerReadableEnvelope(buildPlaintextEnvelope(PAYLOAD), ROUTE),
    ).resolves.toMatchObject({ protection: "plaintext" });
  });
});
