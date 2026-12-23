import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({ configuredClientId: vi.fn(() => "app-client") }));
vi.mock("./auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("./message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./message-client")>();
  return {
    ...actual,
    getGroup: vi.fn(),
    listGroupMembers: vi.fn(),
  };
});
vi.mock("./message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./message-crypto-store")>();
  return {
    ...actual,
    getCryptoGroupWrapCoverage: vi.fn(),
    getCryptoReadiness: vi.fn(),
    reservePreparedSend: vi.fn(),
  };
});

import { configuredClientId } from "./auth-client";
import {
  MessageServiceError,
  getGroup,
  listGroupMembers,
  type Message,
  type MessageGroup,
} from "./message-client";
import {
  getCryptoGroupWrapCoverage,
  getCryptoReadiness,
  reservePreparedSend,
} from "./message-crypto-store";
import {
  MESSAGE_E2EE_SUITE,
  MESSAGE_MANAGED_SUITE,
  MessageProtocolError,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  decodeContentEnvelope,
  encodeContentEnvelope,
} from "./message-crypto-protocol";
import {
  assertEnvelopeForProtection,
  canUserPostInConversation,
  composeServerEnvelope,
  conversationNotificationPath,
  decodeMessageForServerView,
  getConversationForViewer,
  getE2eeGroupReadiness,
  isValidEnvelopeForProtection,
  listAllGroupMembers,
  messageSourceApp,
  reservePreparedMessage,
  senderNameForUser,
  threadNotificationPath,
  toClientWrap,
} from "./message-server";

const mockConfigured = vi.mocked(configuredClientId);
const mockGetGroup = vi.mocked(getGroup);
const mockListMembers = vi.mocked(listGroupMembers);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockReadiness = vi.mocked(getCryptoReadiness);
const mockReserve = vi.mocked(reservePreparedSend);

const GROUP_ID = "group-1";
const ROOT_ID = "root-1";
const KEY_HEX = "0123456789abcdef".repeat(4);
const PLAINTEXT = { kind: "demo_note" as const, subject: "Subject", body: "Body" };

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room",
    displayName: "Team Room",
    contentProtection: "managed",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    membershipVersion: 1,
    role: "member",
    createdAt: 100,
    updatedAt: 100,
    ...overrides,
  };
}

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: "message-1",
    sourceApp: "app-client",
    senderPrincipal: "user:sub-a",
    senderAuthSub: "sub-a",
    senderKind: "user",
    contentProtection: "plaintext",
    contentEnvelope: buildPlaintextEnvelope(PLAINTEXT),
    idempotencyKey: "key-12345678",
    createdAt: 100,
    ...overrides,
  };
}

function serviceError(status = 404): MessageServiceError {
  return new MessageServiceError({ source: "message", status, code: "not_found" });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.MESSAGE_CONTENT_KEY = KEY_HEX;
  mockConfigured.mockReturnValue("app-client");
  mockCoverage.mockReturnValue({
    complete: true,
    present: 2,
    required: 2,
    missingCount: 0,
    staleCount: 0,
  });
});

describe("server envelope composition and validation", () => {
  it("returns the configured source app and sanitized sender display name", () => {
    expect(messageSourceApp()).toBe("app-client");
    expect(senderNameForUser({ name: "  Alice  ", username: "alice" })).toBe("Alice");
    expect(senderNameForUser({ name: "   ", username: "alice" })).toBe("alice");
    expect(senderNameForUser({ name: "\u0007", username: "bad\u0000" })).toBeUndefined();
  });

  it("validates envelopes against their declared protection", () => {
    const plaintext = buildPlaintextEnvelope(PLAINTEXT);
    expect(isValidEnvelopeForProtection(plaintext, "plaintext")).toBe(true);
    expect(isValidEnvelopeForProtection(plaintext, "managed")).toBe(false);
    expect(isValidEnvelopeForProtection("not-base64!", "plaintext")).toBe(false);
    expect(isValidEnvelopeForProtection("", "plaintext")).toBe(false);
    expect(assertEnvelopeForProtection(plaintext, "plaintext")).toBe(plaintext);
    expect(() => assertEnvelopeForProtection(plaintext, "managed")).toThrow(
      MessageProtocolError,
    );
  });

  it("composes canonical plaintext and managed envelopes bound to the route", async () => {
    const plaintext = await composeServerEnvelope({
      protection: "plaintext",
      payload: PLAINTEXT,
      groupId: GROUP_ID,
    });
    expect(decodeContentEnvelope(plaintext).body).toMatchObject({
      protection: "plaintext",
      payload: PLAINTEXT,
    });
    const managed = await composeServerEnvelope({
      protection: "managed",
      payload: PLAINTEXT,
      groupId: GROUP_ID,
      rootMessageId: ROOT_ID,
    });
    expect(decodeContentEnvelope(managed).body).toEqual({
      v: 1,
      protection: "managed",
      suite: MESSAGE_MANAGED_SUITE,
      nonce: expect.any(String),
      ciphertext: expect.any(String),
    });
    expect(managed).not.toContain("Subject");
    expect(managed).not.toContain("Body");
    expect(mockConfigured).toHaveBeenCalled();
  });

  it("fails closed when the managed content key is unavailable", async () => {
    delete process.env.MESSAGE_CONTENT_KEY;
    await expect(
      composeServerEnvelope({ protection: "managed", payload: PLAINTEXT, groupId: GROUP_ID }),
    ).rejects.toThrow();
  });
});

describe("prepared message reservation", () => {
  const base = {
    authSub: "sub-a",
    route: "message.group.send",
    idempotencyKey: "key-12345678",
    contentProtection: "plaintext" as const,
    contentEnvelope: buildPlaintextEnvelope(PLAINTEXT),
  };

  it("reserves valid envelopes and returns the service envelope input", async () => {
    mockReserve.mockReturnValue({
      status: "reserved",
      prepared: {
        authSub: "sub-a",
        route: "message.group.send",
        idempotencyKey: "key-12345678",
        requestHash: "h".repeat(64),
        contentProtection: "plaintext",
        contentEnvelope: base.contentEnvelope,
        notificationPath: "/messages/conversations/group-1",
        createdAt: 1,
        expiresAt: 2,
      },
    });
    const result = await reservePreparedMessage({
      ...base,
      notificationPath: "/messages/conversations/group-1",
      hash: { groupId: GROUP_ID, recipients: ["sub-b", "sub-c"] },
    });
    expect(result).toMatchObject({
      ok: true,
      envelopeInput: {
        idempotencyKey: "key-12345678",
        contentProtection: "plaintext",
        contentEnvelope: base.contentEnvelope,
        notificationPath: "/messages/conversations/group-1",
      },
    });
    expect(mockReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        authSub: "sub-a",
        route: "message.group.send",
        notificationPath: "/messages/conversations/group-1",
      }),
    );
  });

  it("omits a null stored notification path and rejects invalid relative links", async () => {
    mockReserve.mockReturnValue({
      status: "reused",
      prepared: {
        authSub: "sub-a",
        route: "message.group.send",
        idempotencyKey: "key-12345678",
        requestHash: "h".repeat(64),
        contentProtection: "plaintext",
        contentEnvelope: base.contentEnvelope,
        notificationPath: null,
        createdAt: 1,
        expiresAt: 2,
      },
    });
    const result = await reservePreparedMessage({ ...base, hash: { groupId: GROUP_ID } });
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.envelopeInput.notificationPath).toBeUndefined();
    expect(mockReserve).toHaveBeenCalledWith(
      expect.not.objectContaining({ notificationPath: expect.anything() }),
    );

    for (const notificationPath of [
      "https://evil.test/x",
      "//evil.test/x",
      "/x?query=1",
      "/x#fragment",
      "/x\\y",
    ]) {
      expect(
        await reservePreparedMessage({
          ...base,
          notificationPath,
          hash: { groupId: GROUP_ID },
        }),
      ).toEqual({
        ok: false,
        code: "prepared_expired",
        message: "The notification link is invalid.",
      });
    }
    expect(mockReserve).toHaveBeenCalledTimes(1);
  });

  it("rejects envelopes that do not match their protection before reserving", async () => {
    await expect(
      reservePreparedMessage({
        ...base,
        contentProtection: "managed",
        hash: {},
      }),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    expect(mockReserve).not.toHaveBeenCalled();
  });

  it("maps cache conflicts, expiry, and store validation failures", async () => {
    const prepared = {
      authSub: "sub-a",
      route: "message.group.send",
      idempotencyKey: "key-12345678",
      requestHash: "h".repeat(64),
      contentProtection: "plaintext" as const,
      contentEnvelope: base.contentEnvelope,
      notificationPath: null,
      createdAt: 1,
      expiresAt: 2,
    };
    mockReserve.mockReturnValue({ status: "conflict", prepared });
    expect(await reservePreparedMessage({ ...base, hash: {} })).toMatchObject({
      ok: false,
      code: "idempotency_conflict",
    });

    mockReserve.mockReturnValue({ status: "expired", prepared });
    expect(await reservePreparedMessage({ ...base, hash: {} })).toMatchObject({
      ok: false,
      code: "prepared_expired",
      message: expect.stringContaining("draft request expired"),
    });

    mockReserve.mockImplementation(() => {
      throw new Error("unexpected");
    });
    await expect(reservePreparedMessage({ ...base, hash: {} })).rejects.toThrow("unexpected");
  });
});

describe("notification paths and conversation access", () => {
  it("derives encoded relative conversation and thread links", () => {
    expect(conversationNotificationPath("group/with slash")).toBe(
      "/messages/conversations/group%2Fwith%20slash",
    );
    expect(threadNotificationPath("thread?x")).toBe("/messages/threads/thread%3Fx");
  });

  it("prefers active membership and falls back to admin read-only all-group access", async () => {
    mockGetGroup.mockResolvedValueOnce({ group: group({ role: "owner" }) });
    expect(
      await getConversationForViewer("token", { sub: "sub-a", role: "guest" }, GROUP_ID),
    ).toMatchObject({ mode: "owner", membershipRole: "owner", readScope: "member" });
    expect(mockGetGroup).toHaveBeenCalledWith("token", "member", GROUP_ID);

    mockGetGroup.mockRejectedValueOnce(serviceError(404));
    mockGetGroup.mockResolvedValueOnce({ group: group({ role: null }) });
    expect(
      await getConversationForViewer("token", { sub: "sub-admin", role: "admin" }, GROUP_ID),
    ).toMatchObject({ mode: "admin_read_only", membershipRole: null, readScope: "all" });
    expect(mockGetGroup).toHaveBeenLastCalledWith("token", "all", GROUP_ID);
  });

  it("returns null for non-member guests, denied admins, and fails closed on other errors", async () => {
    mockGetGroup.mockRejectedValue(serviceError(403));
    expect(
      await getConversationForViewer("token", { sub: "sub-a", role: "guest" }, GROUP_ID),
    ).toBeNull();

    mockGetGroup.mockRejectedValueOnce(serviceError(403));
    mockGetGroup.mockRejectedValueOnce(serviceError(404));
    expect(
      await getConversationForViewer("token", { sub: "sub-admin", role: "admin" }, GROUP_ID),
    ).toBeNull();

    mockGetGroup.mockRejectedValue(serviceError(500));
    await expect(
      getConversationForViewer("token", { sub: "sub-a", role: "guest" }, GROUP_ID),
    ).rejects.toBeInstanceOf(MessageServiceError);
  });

  it("follows member pagination with a bounded page limit", async () => {
    mockListMembers
      .mockResolvedValueOnce({
        members: [
          { authSub: "sub-a", role: "owner", addedAt: 1 },
          { authSub: "sub-b", role: "member", addedAt: 2 },
        ],
        nextCursor: "next",
      })
      .mockResolvedValueOnce({
        members: [{ authSub: "sub-c", role: "member", addedAt: 3 }],
      });
    await expect(listAllGroupMembers("token", "member", GROUP_ID)).resolves.toEqual([
      "sub-a",
      "sub-b",
      "sub-c",
    ]);
    expect(mockListMembers).toHaveBeenNthCalledWith(1, "token", "member", GROUP_ID, {
      limit: 200,
    });
    expect(mockListMembers).toHaveBeenNthCalledWith(2, "token", "member", GROUP_ID, {
      limit: 200,
      cursor: "next",
    });
  });

  it("fails closed if member pagination never terminates", async () => {
    mockListMembers.mockResolvedValue({
      members: [],
      nextCursor: "loop",
    });
    await expect(listAllGroupMembers("token", "member", GROUP_ID)).rejects.toBeInstanceOf(
      MessageServiceError,
    );
  });

  it("reports E2EE readiness against the full roster and strips wrap timestamps", async () => {
    mockListMembers.mockResolvedValue({
      members: [
        { authSub: "sub-a", role: "owner", addedAt: 1 },
        { authSub: "sub-b", role: "member", addedAt: 2 },
      ],
    });
    mockCoverage.mockReturnValue({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    await expect(getE2eeGroupReadiness("token", GROUP_ID)).resolves.toEqual({
      roster: ["sub-a", "sub-b"],
      coverageComplete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    expect(mockCoverage).toHaveBeenCalledWith(GROUP_ID, ["sub-a", "sub-b"]);
    expect(getCryptoReadiness).toBe(mockReadiness);

    expect(
      toClientWrap({
        groupId: GROUP_ID,
        recipientAuthSub: "sub-a",
        suite: MESSAGE_E2EE_SUITE,
        recipientFingerprint: "a".repeat(64),
        ephemeralPublicKey: "eph",
        nonce: "nonce",
        wrappedKey: "wrapped",
        createdByAuthSub: "sub-a",
        createdAt: 10,
      }),
    ).toEqual({
      groupId: GROUP_ID,
      recipientAuthSub: "sub-a",
      suite: MESSAGE_E2EE_SUITE,
      recipientFingerprint: "a".repeat(64),
      ephemeralPublicKey: "eph",
      nonce: "nonce",
      wrappedKey: "wrapped",
      createdByAuthSub: "sub-a",
    });
    expect(toClientWrap(null)).toBeNull();
  });

  it("computes posting eligibility from membership mode and policy", () => {
    const base = { group: group(), mode: "member" as const, readScope: "member" as const };
    expect(
      canUserPostInConversation({
        ...base,
        membershipRole: "member",
        mode: "member",
      }),
    ).toBe(true);
    expect(
      canUserPostInConversation({
        ...base,
        group: group({ postPolicy: "owners" }),
        membershipRole: "member",
      }),
    ).toBe(false);
    expect(
      canUserPostInConversation({
        ...base,
        group: group({ postPolicy: "owners" }),
        membershipRole: "owner",
        mode: "owner",
      }),
    ).toBe(true);
    expect(
      canUserPostInConversation({
        ...base,
        membershipRole: null,
        mode: "admin_read_only",
      }),
    ).toBe(false);
  });
});

describe("authorized server-side decoding", () => {
  it("decodes plaintext and managed messages or returns metadata when content is absent", async () => {
    await expect(decodeMessageForServerView(message())).resolves.toEqual({
      kind: "decoded",
      protection: "plaintext",
      payload: PLAINTEXT,
    });
    const { contentEnvelope } = message();
    const plainMetadataOnly = { ...message() };
    delete plainMetadataOnly.contentEnvelope;
    await expect(decodeMessageForServerView(plainMetadataOnly)).resolves.toEqual({
      kind: "metadata",
      protection: "plaintext",
    });

    const managedEnvelope = await composeServerEnvelope({
      protection: "managed",
      payload: PLAINTEXT,
      groupId: GROUP_ID,
    });
    await expect(
      decodeMessageForServerView(
        message({
          groupId: GROUP_ID,
          contentProtection: "managed",
          contentEnvelope: managedEnvelope,
        }),
      ),
    ).resolves.toEqual({
      kind: "decoded",
      protection: "managed",
      payload: PLAINTEXT,
    });
    expect(contentEnvelope).toBeTruthy();
  });

  it("keeps E2EE opaque and returns metadata for fields-only legacy rows", async () => {
    const e2eeEnvelope = encodeContentEnvelope(
      buildEncryptedEnvelopeBody({
        protection: "e2ee",
        suite: MESSAGE_E2EE_SUITE,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array([1, 2, 3]),
      }),
    );
    await expect(
      decodeMessageForServerView(
        message({ contentProtection: "e2ee", contentEnvelope: e2eeEnvelope }),
      ),
    ).resolves.toEqual({ kind: "e2ee", protection: "e2ee", envelope: e2eeEnvelope });
    const managedMetadataOnly = { ...message() };
    delete managedMetadataOnly.contentEnvelope;
    await expect(
      decodeMessageForServerView({
        ...managedMetadataOnly,
        contentProtection: "managed",
      }),
    ).resolves.toEqual({ kind: "metadata", protection: "managed" });
  });

  it("rejects protection mismatches and tampered managed AAD context", async () => {
    const managedEnvelope = await composeServerEnvelope({
      protection: "managed",
      payload: PLAINTEXT,
      groupId: GROUP_ID,
    });
    await expect(
      decodeMessageForServerView(
        message({
          groupId: GROUP_ID,
          contentProtection: "plaintext",
          contentEnvelope: managedEnvelope,
        }),
      ),
    ).rejects.toBeInstanceOf(MessageProtocolError);
    await expect(
      decodeMessageForServerView(
        message({
          groupId: "other-group",
          contentProtection: "managed",
          contentEnvelope: managedEnvelope,
        }),
      ),
    ).rejects.toBeInstanceOf(MessageProtocolError);
  });
});
