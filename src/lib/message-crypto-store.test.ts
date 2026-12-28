import { createHash } from "node:crypto";
import fs from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const TEST_DB = vi.hoisted(() => {
  const relative = `data/app/message-crypto-store-test-${process.pid}-${Date.now()}.db`;
  process.env.DATABASE_URL = `file:${relative}`;
  return `${process.cwd()}/${relative}`;
});

import {
  PREPARED_SEND_EXPIRED_RETENTION_SECONDS,
  PREPARED_SEND_TTL_SECONDS,
  MessageCryptoStoreError,
  createCryptoGroupWrapRepair,
  createCryptoIdentity,
  createInitialCryptoBackup,
  getCryptoBackup,
  getCryptoGroupWrapCoverage,
  getCryptoIdentity,
  getCryptoReadiness,
  getOwnCryptoGroupWrap,
  listCryptoGroupWrapRecipientSubjects,
  normalizePublicIdentityInput,
  purgeExpiredPreparedSends,
  reservePreparedSend,
  resetCryptoIdentity,
  updateCryptoBackup,
  writeInitialCryptoGroupWraps,
} from "./message-crypto-store";
import {
  MESSAGE_E2EE_SUITE,
  encodeBase64Url,
  writeIdentityUnsignedJson,
  writePublicIdentityJson,
  type MessageBackupMetadata,
  type MessageWrapFields,
} from "./message-crypto-protocol";
import { getDb, wipeAuthKeyedAppData } from "./db";

interface FakeIdentity {
  publicIdentityJson: string;
  fingerprint: string;
}

async function fakeIdentity(seed: number): Promise<FakeIdentity> {
  const agreementPublicKey = encodeBase64Url(new Uint8Array(32).fill(seed));
  const signingPublicKey = encodeBase64Url(new Uint8Array(32).fill(seed + 1));
  const unsigned = {
    v: 1 as const,
    suite: MESSAGE_E2EE_SUITE,
    agreementPublicKey,
    signingPublicKey,
  };
  const signature = encodeBase64Url(new Uint8Array(64).fill(seed + 2));
  const publicIdentityJson = writePublicIdentityJson({ ...unsigned, signature });
  const fingerprint = createHash("sha256")
    .update(writeIdentityUnsignedJson(unsigned), "utf8")
    .digest("hex");
  return { publicIdentityJson, fingerprint };
}

async function registerIdentity(authSub: string, seed: number, now = 1_700_000_000) {
  const identity = await fakeIdentity(seed);
  const created = createCryptoIdentity({
    authSub,
    publicIdentityJson: identity.publicIdentityJson,
    fingerprint: identity.fingerprint,
    now,
  });
  expect(created.status).toBe("created");
  return identity;
}

function metadata(ciphertextByte = 1): Omit<MessageBackupMetadata, "version"> {
  return {
    authSub: "ignored",
    identityFingerprint: "ignored",
    suite: MESSAGE_E2EE_SUITE,
    kdf: "PBKDF2-SHA-256",
    kdfIterations: 600_000,
    salt: encodeBase64Url(new Uint8Array(16).fill(2)),
    nonce: encodeBase64Url(new Uint8Array(12).fill(3)),
    ciphertext: encodeBase64Url(new Uint8Array(32).fill(ciphertextByte)),
  } as Omit<MessageBackupMetadata, "version">;
}

function wrapFor(input: {
  groupId: string;
  recipientAuthSub: string;
  recipientFingerprint: string;
  createdByAuthSub?: string;
  seed?: number;
}): MessageWrapFields {
  return {
    groupId: input.groupId,
    recipientAuthSub: input.recipientAuthSub,
    suite: MESSAGE_E2EE_SUITE,
    recipientFingerprint: input.recipientFingerprint,
    ephemeralPublicKey: encodeBase64Url(new Uint8Array(32).fill(input.seed ?? 4)),
    nonce: encodeBase64Url(new Uint8Array(12).fill(input.seed ?? 5)),
    wrappedKey: encodeBase64Url(new Uint8Array(48).fill(input.seed ?? 6)),
    createdByAuthSub: input.createdByAuthSub ?? "sub-owner",
  };
}

async function seedIdentityWithBackup(authSub: string, seed: number, now = 1_700_000_000) {
  const identity = await registerIdentity(authSub, seed, now);
  const backup = createInitialCryptoBackup({
    authSub,
    identityFingerprint: identity.fingerprint,
    metadata: metadata(seed),
    now,
  });
  expect(backup.status).toBe("created");
  return identity;
}

beforeEach(() => {
  const db = getDb();
  for (const table of [
    "message_prepared_sends",
    "message_crypto_group_wraps",
    "message_crypto_backups",
    "message_crypto_identities",
    "verified_identities",
    "user_roles",
    "site_config",
  ]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
});

afterAll(() => {
  try {
    getDb().close();
  } catch {
    // ignore close errors
  }
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.rmSync(TEST_DB + suffix, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("public identity normalization and create-only identity", () => {
  it("normalizes canonical public documents and rejects invalid or mismatched input", async () => {
    const identity = await fakeIdentity(10);
    expect(
      normalizePublicIdentityInput({
        publicIdentityJson: identity.publicIdentityJson,
        fingerprint: identity.fingerprint,
      }),
    ).toEqual({
      document: JSON.parse(identity.publicIdentityJson),
      publicIdentityJson: identity.publicIdentityJson,
      fingerprint: identity.fingerprint,
      suite: MESSAGE_E2EE_SUITE,
    });
    expect(() =>
      normalizePublicIdentityInput({
        publicIdentityJson: identity.publicIdentityJson,
        fingerprint: "b".repeat(64),
      }),
    ).toThrow(MessageCryptoStoreError);
    expect(() =>
      normalizePublicIdentityInput({ publicIdentityJson: "{not json" }),
    ).toThrow(MessageCryptoStoreError);
    const pretty = JSON.stringify(JSON.parse(identity.publicIdentityJson), null, 2);
    expect(() => normalizePublicIdentityInput({ publicIdentityJson: pretty })).toThrowError(
      /canonical/,
    );
  });

  it("creates identities once and never silently overwrites a conflict", async () => {
    const first = await fakeIdentity(20);
    const second = await fakeIdentity(30);
    const created = createCryptoIdentity({
      authSub: "sub-a",
      publicIdentityJson: first.publicIdentityJson,
      fingerprint: first.fingerprint,
      now: 100,
    });
    expect(created).toMatchObject({ status: "created", identity: { createdAt: 100 } });
    const same = createCryptoIdentity({
      authSub: "sub-a",
      publicIdentityJson: first.publicIdentityJson,
      fingerprint: first.fingerprint,
      now: 200,
    });
    expect(same).toMatchObject({ status: "conflict", identity: { createdAt: 100 } });
    const different = createCryptoIdentity({
      authSub: "sub-a",
      publicIdentityJson: second.publicIdentityJson,
      fingerprint: second.fingerprint,
      now: 300,
    });
    expect(different).toMatchObject({
      status: "conflict",
      identity: { fingerprint: first.fingerprint },
    });
    expect(getCryptoIdentity("sub-a")?.fingerprint).toBe(first.fingerprint);
    expect(getCryptoIdentity("missing")).toBeNull();
  });
});

describe("encrypted backup creation and compare-and-swap", () => {
  it("requires an identity and creates the initial backup once", async () => {
    const identity = await registerIdentity("sub-a", 40, 500);
    expect(
      createInitialCryptoBackup({ authSub: "sub-missing", metadata: metadata(), now: 510 }),
    ).toMatchObject({ status: "identity_missing" });
    expect(
      createInitialCryptoBackup({
        authSub: "sub-a",
        identityFingerprint: "b".repeat(64),
        metadata: metadata(),
        now: 510,
      }),
    ).toMatchObject({ status: "fingerprint_mismatch" });
    expect(getCryptoReadiness("sub-a")).toMatchObject({ ready: false, backupVersion: null });
    expect(
      createInitialCryptoBackup({
        authSub: "sub-a",
        identityFingerprint: identity.fingerprint,
        metadata: metadata(1),
        now: 510,
      }),
    ).toMatchObject({ status: "created", backup: { version: 1, updatedAt: 510 } });
    expect(getCryptoReadiness("sub-a")).toMatchObject({
      ready: true,
      backupVersion: 1,
    });
    expect(
      createInitialCryptoBackup({
        authSub: "sub-a",
        identityFingerprint: identity.fingerprint,
        metadata: metadata(2),
        now: 520,
      }),
    ).toMatchObject({ status: "conflict", backup: { version: 1 } });
    expect(getCryptoBackup("sub-a")?.version).toBe(1);
  });

  it("updates backups with monotonic expectedVersion CAS and rejects stale writes", async () => {
    const identity = await registerIdentity("sub-a", 50, 100);
    createInitialCryptoBackup({
      authSub: "sub-a",
      identityFingerprint: identity.fingerprint,
      metadata: metadata(1),
      now: 100,
    });
    expect(
      updateCryptoBackup({
        authSub: "sub-a",
        expectedVersion: 9,
        identityFingerprint: identity.fingerprint,
        metadata: metadata(2),
        now: 110,
      }),
    ).toMatchObject({ status: "conflict", backup: { version: 1 } });
    expect(
      updateCryptoBackup({
        authSub: "sub-a",
        expectedVersion: 1,
        identityFingerprint: "b".repeat(64),
        metadata: metadata(2),
        now: 110,
      }),
    ).toMatchObject({ status: "fingerprint_mismatch" });
    expect(
      updateCryptoBackup({
        authSub: "sub-a",
        expectedVersion: 1,
        identityFingerprint: identity.fingerprint,
        metadata: metadata(2),
        now: 110,
      }),
    ).toMatchObject({ status: "updated", backup: { version: 2, updatedAt: 110 } });
    expect(getCryptoBackup("sub-a")?.version).toBe(2);
    expect(() =>
      updateCryptoBackup({
        authSub: "sub-a",
        expectedVersion: 0,
        metadata: metadata(3),
      }),
    ).toThrow(MessageCryptoStoreError);
  });
});

describe("group wraps, coverage, repair, and cleanup", () => {
  it("writes the exact active roster wraps once and enforces creator/roster/fingerprint guards", async () => {
    const owner = await seedIdentityWithBackup("sub-owner", 60, 1_000);
    const peer = await seedIdentityWithBackup("sub-peer", 70, 1_000);
    const wraps = [
      wrapFor({
        groupId: "g1",
        recipientAuthSub: "sub-owner",
        recipientFingerprint: owner.fingerprint,
      }),
      wrapFor({
        groupId: "g1",
        recipientAuthSub: "sub-peer",
        recipientFingerprint: peer.fingerprint,
      }),
    ];
    expect(() =>
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-peer",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner", "sub-peer"],
        wraps,
        now: 1_010,
      }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() =>
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner"],
        wraps,
        now: 1_010,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() =>
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner", "sub-peer"],
        wraps: [
          wraps[0]!,
          wrapFor({
            groupId: "g1",
            recipientAuthSub: "sub-peer",
            recipientFingerprint: "c".repeat(64),
          }),
        ],
        now: 1_010,
      }),
    ).toThrow(expect.objectContaining({ code: "stale_state" }));
    expect(
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner", "sub-peer"],
        wraps,
        now: 1_010,
      }),
    ).toEqual({ inserted: 2, unchanged: 0 });
    expect(
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner", "sub-peer"],
        wraps,
        now: 1_020,
      }),
    ).toEqual({ inserted: 0, unchanged: 2 });
    expect(() =>
      writeInitialCryptoGroupWraps({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        groupCreatorAuthSub: "sub-owner",
        activeRoster: ["sub-owner", "sub-peer"],
        wraps: [wraps[0]!, { ...wraps[1]!, nonce: encodeBase64Url(new Uint8Array(12).fill(9)) }],
        now: 1_020,
      }),
    ).toThrow(expect.objectContaining({ code: "write_once" }));
    expect(listCryptoGroupWrapRecipientSubjects("g1")).toEqual(["sub-owner", "sub-peer"]);
    expect(getOwnCryptoGroupWrap({ authSub: "sub-peer", groupId: "g1", activeMember: true }))
      .toMatchObject({ recipientAuthSub: "sub-peer", createdAt: 1_010 });
    expect(() =>
      getOwnCryptoGroupWrap({ authSub: "sub-peer", groupId: "g1", activeMember: false }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("reports missing, stale, and complete wrap coverage against the active roster", async () => {
    const owner = await seedIdentityWithBackup("sub-owner", 80, 1_000);
    const peer = await seedIdentityWithBackup("sub-peer", 90, 1_000);
    expect(getCryptoGroupWrapCoverage("g1", ["sub-owner", "sub-peer"])).toEqual({
      complete: false,
      present: 0,
      required: 2,
      missingCount: 2,
      staleCount: 0,
    });
    writeInitialCryptoGroupWraps({
      groupId: "g1",
      callerAuthSub: "sub-owner",
      groupCreatorAuthSub: "sub-owner",
      activeRoster: ["sub-owner", "sub-peer"],
      wraps: [
        wrapFor({ groupId: "g1", recipientAuthSub: "sub-owner", recipientFingerprint: owner.fingerprint }),
        wrapFor({ groupId: "g1", recipientAuthSub: "sub-peer", recipientFingerprint: peer.fingerprint }),
      ],
      now: 1_010,
    });
    expect(getCryptoGroupWrapCoverage("g1", ["sub-owner", "sub-peer"]).complete).toBe(true);
    getDb()
      .prepare(
        "UPDATE message_crypto_group_wraps SET recipient_fingerprint = ? WHERE group_id = ? AND recipient_auth_sub = ?",
      )
      .run("d".repeat(64), "g1", "sub-peer");
    expect(getCryptoGroupWrapCoverage("g1", ["sub-owner", "sub-peer"])).toEqual({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 0,
      staleCount: 1,
    });
    expect(getCryptoGroupWrapCoverage("g1", []).complete).toBe(false);
  });

  it("repairs missing wraps only for active roster recipients with pre-existing identities", async () => {
    await seedIdentityWithBackup("sub-owner", 100, 1_000);
    const peer = await seedIdentityWithBackup("sub-peer", 110, 1_000);
    const base = {
      groupId: "g1",
      callerAuthSub: "sub-owner",
      recipientAuthSub: "sub-peer",
      activeRoster: ["sub-owner", "sub-peer"],
      callerIsActiveMember: true,
      groupCreatedAt: 1_000,
    };
    const wrap = wrapFor({
      groupId: "g1",
      recipientAuthSub: "sub-peer",
      recipientFingerprint: peer.fingerprint,
      createdByAuthSub: "sub-owner",
      seed: 7,
    });
    expect(() =>
      createCryptoGroupWrapRepair({ ...base, wrap, callerIsActiveMember: false, now: 1_010 }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() =>
      createCryptoGroupWrapRepair({
        ...base,
        wrap,
        activeRoster: ["sub-owner"],
        now: 1_010,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() =>
      createCryptoGroupWrapRepair({
        ...base,
        groupCreatedAt: 900,
        wrap,
        now: 1_010,
      }),
    ).toThrow(expect.objectContaining({ code: "stale_state" }));
    expect(
      createCryptoGroupWrapRepair({ ...base, wrap, now: 1_010 }),
    ).toMatchObject({ status: "created", wrap: { createdAt: 1_010 } });
    expect(createCryptoGroupWrapRepair({ ...base, wrap, now: 1_020 })).toMatchObject({
      status: "unchanged",
    });
    expect(() =>
      createCryptoGroupWrapRepair({
        ...base,
        wrap: { ...wrap, nonce: encodeBase64Url(new Uint8Array(12).fill(8)) },
        now: 1_020,
      }),
    ).toThrow(expect.objectContaining({ code: "write_once" }));
  });

  it("blocks repairing old groups after an identity reset and cleans wraps by group or all", async () => {
    const owner = await seedIdentityWithBackup("sub-owner", 120, 1_000);
    const peer = await seedIdentityWithBackup("sub-peer", 130, 1_000);
    const wraps = [
      wrapFor({ groupId: "g1", recipientAuthSub: "sub-owner", recipientFingerprint: owner.fingerprint }),
      wrapFor({ groupId: "g1", recipientAuthSub: "sub-peer", recipientFingerprint: peer.fingerprint }),
    ];
    writeInitialCryptoGroupWraps({
      groupId: "g1",
      callerAuthSub: "sub-owner",
      groupCreatorAuthSub: "sub-owner",
      activeRoster: ["sub-owner", "sub-peer"],
      wraps,
      now: 1_010,
    });
    const replacement = await fakeIdentity(140);
    const reset = resetCryptoIdentity({
      authSub: "sub-peer",
      expectedFingerprint: peer.fingerprint,
      expectedBackupVersion: 1,
      publicIdentityJson: replacement.publicIdentityJson,
      fingerprint: replacement.fingerprint,
      metadata: metadata(9),
      now: 2_000,
    });
    expect(reset).toMatchObject({ status: "reset", deletedWraps: 1 });
    expect(listCryptoGroupWrapRecipientSubjects("g1")).toEqual(["sub-owner"]);
    expect(() =>
      createCryptoGroupWrapRepair({
        groupId: "g1",
        callerAuthSub: "sub-owner",
        recipientAuthSub: "sub-peer",
        wrap: wrapFor({
          groupId: "g1",
          recipientAuthSub: "sub-peer",
          recipientFingerprint: replacement.fingerprint,
          createdByAuthSub: "sub-owner",
          seed: 11,
        }),
        activeRoster: ["sub-owner", "sub-peer"],
        callerIsActiveMember: true,
        groupCreatedAt: 1_000,
        now: 2_010,
      }),
    ).toThrow(expect.objectContaining({ code: "stale_state" }));
  });
});

describe("explicit reset CAS and prepared-send cache", () => {
  it("resets only on fingerprint + backup-version CAS and keeps wraps created for others", async () => {
    const alice = await seedIdentityWithBackup("sub-alice", 150, 1_000);
    const bob = await seedIdentityWithBackup("sub-bob", 160, 1_000);
    writeInitialCryptoGroupWraps({
      groupId: "g1",
      callerAuthSub: "sub-alice",
      groupCreatorAuthSub: "sub-alice",
      activeRoster: ["sub-alice", "sub-bob"],
      wraps: [
        wrapFor({
          groupId: "g1",
          recipientAuthSub: "sub-alice",
          recipientFingerprint: alice.fingerprint,
          createdByAuthSub: "sub-alice",
        }),
        wrapFor({
          groupId: "g1",
          recipientAuthSub: "sub-bob",
          recipientFingerprint: bob.fingerprint,
          createdByAuthSub: "sub-alice",
        }),
      ],
      now: 1_010,
    });
    reservePreparedSend({
      authSub: "sub-alice",
      route: "message.group.send",
      idempotencyKey: "key-1",
      requestHash: "a".repeat(64),
      contentProtection: "managed",
      contentEnvelope: "AAAA",
      now: 1_020,
    });
    const replacement = await fakeIdentity(170);
    expect(
      resetCryptoIdentity({
        authSub: "sub-alice",
        expectedFingerprint: "b".repeat(64),
        expectedBackupVersion: 1,
        publicIdentityJson: replacement.publicIdentityJson,
        fingerprint: replacement.fingerprint,
        metadata: metadata(9),
        now: 2_000,
      }),
    ).toMatchObject({ status: "conflict", currentFingerprint: alice.fingerprint });
    expect(
      resetCryptoIdentity({
        authSub: "sub-alice",
        expectedFingerprint: alice.fingerprint,
        expectedBackupVersion: 2,
        publicIdentityJson: replacement.publicIdentityJson,
        fingerprint: replacement.fingerprint,
        metadata: metadata(9),
        now: 2_000,
      }),
    ).toMatchObject({ status: "conflict", currentBackupVersion: 1 });
    const reset = resetCryptoIdentity({
      authSub: "sub-alice",
      expectedFingerprint: alice.fingerprint,
      expectedBackupVersion: 1,
      publicIdentityJson: replacement.publicIdentityJson,
      fingerprint: replacement.fingerprint,
      metadata: metadata(9),
      now: 2_000,
    });
    expect(reset).toMatchObject({
      status: "reset",
      deletedWraps: 1,
      identity: { fingerprint: replacement.fingerprint, createdAt: 2_000 },
      backup: { version: 2, updatedAt: 2_000 },
    });
    expect(listCryptoGroupWrapRecipientSubjects("g1")).toEqual(["sub-bob"]);
    expect(
      reservePreparedSend({
        authSub: "sub-alice",
        route: "message.group.send",
        idempotencyKey: "key-1",
        requestHash: "a".repeat(64),
        contentProtection: "managed",
        contentEnvelope: "AAAA",
        now: 2_000,
      }),
    ).toMatchObject({ status: "reserved" });
    expect(getCryptoReadiness("sub-alice")).toMatchObject({ ready: true, backupVersion: 2 });
  });

  it("reserves, reuses, conflicts, expires, and purges prepared sends at the retention horizon", () => {
    const input = {
      authSub: "sub-a",
      route: "message.group.send",
      idempotencyKey: "key-1",
      requestHash: "a".repeat(64),
      contentProtection: "managed" as const,
      contentEnvelope: "AAAA",
      notificationPath: "/messages/conversations/g1",
      now: 1_000,
    };
    expect(reservePreparedSend(input)).toMatchObject({
      status: "reserved",
      prepared: {
        createdAt: 1_000,
        expiresAt: 1_000 + PREPARED_SEND_TTL_SECONDS,
        notificationPath: "/messages/conversations/g1",
      },
    });
    expect(reservePreparedSend({ ...input, now: 1_100 })).toMatchObject({ status: "reused" });
    expect(
      reservePreparedSend({ ...input, contentEnvelope: "BBBB", now: 1_100 }),
    ).toMatchObject({ status: "conflict" });
    expect(
      reservePreparedSend({ ...input, requestHash: "b".repeat(64), now: 1_100 }),
    ).toMatchObject({ status: "conflict" });
    expect(
      reservePreparedSend({ ...input, notificationPath: null, now: 1_100 }),
    ).toMatchObject({ status: "conflict" });
    expect(
      reservePreparedSend({ ...input, now: 1_000 + PREPARED_SEND_TTL_SECONDS }),
    ).toMatchObject({ status: "expired" });
    expect(
      reservePreparedSend({
        ...input,
        idempotencyKey: "key-null-path",
        notificationPath: null,
        now: 1_000,
      }),
    ).toMatchObject({ status: "reserved", prepared: { notificationPath: null } });
    expect(() =>
      reservePreparedSend({ ...input, idempotencyKey: "key-2", notificationPath: "/bad?q=1" }),
    ).toThrow(MessageCryptoStoreError);

    const expiresAt = 1_000 + PREPARED_SEND_TTL_SECONDS;
    expect(
      purgeExpiredPreparedSends(expiresAt + PREPARED_SEND_EXPIRED_RETENTION_SECONDS - 1),
    ).toBe(0);
    expect(
      reservePreparedSend({ ...input, now: expiresAt + PREPARED_SEND_EXPIRED_RETENTION_SECONDS - 1 }),
    ).toMatchObject({ status: "expired" });
    expect(
      purgeExpiredPreparedSends(expiresAt + PREPARED_SEND_EXPIRED_RETENTION_SECONDS),
    ).toBe(2);
    expect(
      reservePreparedSend({ ...input, now: expiresAt + PREPARED_SEND_EXPIRED_RETENTION_SECONDS }),
    ).toMatchObject({ status: "reserved" });
  });
});

describe("auth-sub-keyed app data wipe", () => {
  it("clears every auth_sub-keyed app row while preserving site_config", async () => {
    const identity = await seedIdentityWithBackup("sub-a", 180, 1_000);
    writeInitialCryptoGroupWraps({
      groupId: "g1",
      callerAuthSub: "sub-a",
      groupCreatorAuthSub: "sub-a",
      activeRoster: ["sub-a"],
      wraps: [
        wrapFor({
          groupId: "g1",
          recipientAuthSub: "sub-a",
          recipientFingerprint: identity.fingerprint,
          createdByAuthSub: "sub-a",
        }),
      ],
      now: 1_010,
    });
    reservePreparedSend({
      authSub: "sub-a",
      route: "message.group.send",
      idempotencyKey: "key",
      requestHash: "a".repeat(64),
      contentProtection: "plaintext",
      contentEnvelope: "AAAA",
      now: 1_010,
    });
    const db = getDb();
    db.prepare("INSERT INTO user_roles (auth_sub, role) VALUES ('sub-a', 'admin')").run();
    db.prepare("INSERT INTO verified_identities (auth_sub) VALUES ('sub-a')").run();
    db.prepare("INSERT INTO site_config (key, value) VALUES ('message_labels', '{}')").run();
    wipeAuthKeyedAppData();
    for (const table of [
      "user_roles",
      "verified_identities",
      "message_crypto_identities",
      "message_crypto_backups",
      "message_crypto_group_wraps",
      "message_prepared_sends",
    ]) {
      expect((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count)
        .toBe(0);
    }
    expect(db.prepare("SELECT value FROM site_config WHERE key = 'message_labels'").get())
      .toEqual({ value: "{}" });
  });
});
