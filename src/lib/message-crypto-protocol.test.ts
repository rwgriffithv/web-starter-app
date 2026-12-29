import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPlaintextEnvelope,
  decodeContentEnvelope,
  decodeBase64UrlStrict,
  encodeBase64Url,
  encodeContentEnvelope,
  messageSendRequestHash,
  sha256Hex,
  validatePublicIdentityDocument,
  writeCanonicalAadJson,
  writeCanonicalPayloadJson,
  writeBackupAadJson,
  writeIdentityUnsignedJson,
  writeMessageSendHashInput,
  writeWrapAadJson,
  validateMessageStructuredPayload,
  type MessageSendHashInput,
  type MessageStructuredPayload,
  type MessageEnvelopeBody,
} from "./message-crypto-protocol";

interface PayloadVector {
  name: string;
  input: MessageStructuredPayload;
  expected: string;
}

interface PayloadAadVector {
  name: string;
  input: {
    protection: "e2ee" | "managed";
    suite: string;
    sourceApp: string;
    groupId?: string;
    rootMessageId?: string;
  };
  expected: string;
}

interface BackupAadVector {
  name: string;
  input: {
    authSub: string;
    identityFingerprint: string;
    suite: string;
    kdf: "PBKDF2-SHA-256";
    kdfIterations: number;
    salt: string;
  };
  expected: string;
}

interface WrapAadVector {
  name: string;
  input: {
    suite: string;
    groupId: string;
    recipientAuthSub: string;
    recipientFingerprint: string;
  };
  expected: string;
}

interface IdentityVector {
  name: string;
  document: string;
  unsignedJson: string;
  fingerprint: string;
}

interface PlaintextEnvelopeVector {
  name: string;
  payload: MessageStructuredPayload;
  expectedCanonical: string;
  expectedEnvelope: string;
}

interface ManagedEnvelopeVector {
  name: string;
  keyHex: string;
  nonce: string;
  payload: MessageStructuredPayload;
  route: { sourceApp: string; groupId?: string; rootMessageId?: string };
  expectedCanonicalPayload: string;
  expectedAad: string;
  expectedCiphertext: string;
  expectedCanonicalEnvelope: string;
  expectedEnvelope: string;
}

interface SendHashVector {
  name: string;
  input: MessageSendHashInput;
  envelopeSha256: string;
  expectedHashInput: string;
  expectedRequestHash: string;
}

interface MalformedEnvelopeVector {
  name: string;
  envelope: string;
  expectedCode: string;
}

interface Fixture {
  version: number;
  canonicalPayloads: PayloadVector[];
  payloadAads: PayloadAadVector[];
  backupAads: BackupAadVector[];
  wrapAads: WrapAadVector[];
  identityDocs: IdentityVector[];
  plaintextEnvelopes: PlaintextEnvelopeVector[];
  managedEnvelopes: ManagedEnvelopeVector[];
  sendHashes: SendHashVector[];
  malformedEnvelopes: MalformedEnvelopeVector[];
}

const fixture = JSON.parse(
  readFileSync(
    join(process.cwd(), "server", "internal", "messages", "testdata", "crypto-vectors.json"),
    "utf8",
  ),
) as Fixture;

describe("message crypto conformance vectors", () => {
  it("loads the shared fixture version", () => {
    expect(fixture.version).toBe(1);
  });

  it("matches canonical payloads", () => {
    for (const vector of fixture.canonicalPayloads) {
      const validated = validateMessageStructuredPayload(vector.input);
      expect(writeCanonicalPayloadJson(validated)).toBe(vector.expected);
    }
  });

  it("matches payload AAD strings", () => {
    for (const vector of fixture.payloadAads) {
      expect(writeCanonicalAadJson(vector.input)).toBe(vector.expected);
    }
  });

  it("matches backup and wrap AAD strings", () => {
    for (const vector of fixture.backupAads) {
      expect(writeBackupAadJson(vector.input)).toBe(vector.expected);
    }
    for (const vector of fixture.wrapAads) {
      expect(writeWrapAadJson(vector.input)).toBe(vector.expected);
    }
  });

  it("matches identity unsigned JSON and fingerprints", async () => {
    for (const vector of fixture.identityDocs) {
      const parsed: unknown = JSON.parse(vector.document);
      const document = validatePublicIdentityDocument(parsed);
      expect(writeIdentityUnsignedJson(document)).toBe(vector.unsignedJson);
      expect(await sha256Hex(vector.unsignedJson)).toBe(vector.fingerprint);
    }
  });

  it("encodes and decodes plaintext envelopes", () => {
    for (const vector of fixture.plaintextEnvelopes) {
      expect(buildPlaintextEnvelope(vector.payload)).toBe(vector.expectedEnvelope);
      const decoded = decodeContentEnvelope(vector.expectedEnvelope);
      expect(decoded.body.protection).toBe("plaintext");
      const canonical = JSON.stringify(decoded.body);
      expect(canonical.length).toBeGreaterThan(0);
      expect(encodeContentEnvelope(decoded.body)).toBe(vector.expectedEnvelope);
    }
  });

  it("shares the managed envelope wire format", () => {
    for (const vector of fixture.managedEnvelopes) {
      const decoded = decodeContentEnvelope(vector.expectedEnvelope);
      expect(decoded.body.protection).toBe("managed");
      if (decoded.body.protection === "plaintext") throw new Error("unexpected plaintext");
      expect(decoded.body.suite).toBe("bcs1-aes256gcm");
      expect(decoded.body.nonce).toBe(vector.nonce);
      expect(decoded.body.ciphertext).toBe(vector.expectedCiphertext);
      const routeAad = writeCanonicalAadJson({
        protection: "managed",
        suite: "bcs1-aes256gcm",
        sourceApp: vector.route.sourceApp,
        ...(vector.route.groupId === undefined ? {} : { groupId: vector.route.groupId }),
        ...(vector.route.rootMessageId === undefined
          ? {}
          : { rootMessageId: vector.route.rootMessageId }),
      });
      expect(routeAad).toBe(vector.expectedAad);
      expect(writeCanonicalPayloadJson(validateMessageStructuredPayload(vector.payload))).toBe(
        vector.expectedCanonicalPayload,
      );
      expect(decoded.encodedBytes).toBe(vector.expectedEnvelope.length);
      const raw = decodeBase64UrlStrict(vector.expectedEnvelope);
      expect(new TextDecoder().decode(raw)).toBe(vector.expectedCanonicalEnvelope);
      expect(encodeBase64Url(raw)).toBe(vector.expectedEnvelope);
    }
  });

  it("matches send hash inputs and request hashes", async () => {
    for (const vector of fixture.sendHashes) {
      expect(writeMessageSendHashInput(vector.input, vector.envelopeSha256)).toBe(
        vector.expectedHashInput,
      );
      expect(await messageSendRequestHash(vector.input)).toBe(vector.expectedRequestHash);
    }
  });

  it("rejects malformed envelopes with the shared codes", () => {
    for (const vector of fixture.malformedEnvelopes) {
      let caught: unknown;
      try {
        decodeContentEnvelope(vector.envelope);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as { code?: string }).code).toBe(vector.expectedCode);
    }
  });

  it("round-trips encrypted envelope bodies through canonical validation", () => {
    const body: MessageEnvelopeBody = {
      v: 1,
      protection: "e2ee",
      suite: "bcs1-x25519-ed25519-aes256gcm-hkdf-sha256",
      nonce: encodeBase64Url(new Uint8Array(12).fill(1)),
      ciphertext: encodeBase64Url(new Uint8Array(47).fill(2)),
    };
    const encoded = encodeContentEnvelope(body);
    const decoded = decodeContentEnvelope(encoded);
    expect(decoded.body).toEqual(body);
  });
});
