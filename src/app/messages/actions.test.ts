import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    acknowledgeModerationWarning: vi.fn(),
    batchGroupMembers: vi.fn(),
    createGroup: vi.fn(),
    deleteGroup: vi.fn(),
    getGroup: vi.fn(),
    patchGroup: vi.fn(),
    sendGroupMessage: vi.fn(),
    updateGroupMemberRole: vi.fn(),
  };
});
vi.mock("@/lib/message-groups", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-groups")>();
  return { ...actual, getMessageRuntimeLimits: vi.fn() };
});
vi.mock("@/lib/message-labels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-labels")>();
  return { ...actual, getMessageLabelCatalog: vi.fn() };
});
vi.mock("@/lib/message-recipients", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-recipients")>();
  return {
    ...actual,
    getE2eeRecipientReadiness: vi.fn(),
    resolveMessageRecipientUsernames: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return {
    ...actual,
    createCryptoGroupWrapRepair: vi.fn(),
    getCryptoGroupWrapCoverage: vi.fn(),
    getCryptoReadiness: vi.fn(),
    listCryptoGroupWrapRecipientSubjects: vi.fn(),
    writeInitialCryptoGroupWraps: vi.fn(),
  };
});
vi.mock("@/lib/message-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-server")>();
  return {
    ...actual,
    composeServerEnvelope: vi.fn(),
    listAllGroupMembers: vi.fn(),
    reservePreparedMessage: vi.fn(),
    senderNameForUser: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  acknowledgeModerationWarning,
  batchGroupMembers,
  createGroup,
  deleteGroup,
  getGroup,
  patchGroup,
  sendGroupMessage,
  updateGroupMemberRole,
  type MessageGroup,
} from "@/lib/message-client";
import { getMessageRuntimeLimits } from "@/lib/message-groups";
import {
  MessageCryptoStoreError,
  createCryptoGroupWrapRepair,
  getCryptoGroupWrapCoverage,
  getCryptoReadiness,
  listCryptoGroupWrapRecipientSubjects,
  writeInitialCryptoGroupWraps,
} from "@/lib/message-crypto-store";
import {
  MessageProtocolError,
  MESSAGE_E2EE_SUITE,
  buildEncryptedEnvelopeBody,
  buildPlaintextEnvelope,
  encodeBase64Url,
  encodeContentEnvelope,
} from "@/lib/message-crypto-protocol";
import {
  composeServerEnvelope,
  listAllGroupMembers,
  reservePreparedMessage,
  senderNameForUser,
} from "@/lib/message-server";
import {
  getE2eeRecipientReadiness,
  resolveMessageRecipientUsernames,
} from "@/lib/message-recipients";
import { getMessageLabelCatalog, type MessageLabelCatalog } from "@/lib/message-labels";
import { makeAppUser, makeMessage } from "@/test/message-fixtures";
import {
  CONTENT_PROTECTION_MISMATCH_MESSAGE,
  GROUP_MEMBERS_IMMUTABLE_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  WARNING_NOT_ACTIVE_MESSAGE,
} from "./error-message";
import {
  CONVERSATION_KEY_ERROR,
  CONVERSATION_PROTECTION_ERROR,
  CONVERSATION_SUBJECT_BODY_ERROR,
} from "./conversation-form";
import {
  addConversationMembersAction,
  createConversationAction,
  deleteConversationAction,
  loadGroupWrapSetupContextAction,
  removeConversationMembersAction,
  sendConversationMessageAction,
  setConversationMemberRoleAction,
  submitInitialGroupWrapsAction,
  submitWrapRepairsAction,
  updateConversationSettingsAction,
  dismissModerationWarningAction,
} from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockCreateGroup = vi.mocked(createGroup);
const mockGetGroup = vi.mocked(getGroup);
const mockSendGroup = vi.mocked(sendGroupMessage);
const mockAcknowledgeModerationWarning = vi.mocked(acknowledgeModerationWarning);
const mockPatchGroup = vi.mocked(patchGroup);
const mockDeleteGroup = vi.mocked(deleteGroup);
const mockBatchMembers = vi.mocked(batchGroupMembers);
const mockUpdateRole = vi.mocked(updateGroupMemberRole);
const mockLimits = vi.mocked(getMessageRuntimeLimits);
const mockCatalog = vi.mocked(getMessageLabelCatalog);
const mockResolveUsernames = vi.mocked(resolveMessageRecipientUsernames);
const mockReadiness = vi.mocked(getE2eeRecipientReadiness);
const mockCryptoReadiness = vi.mocked(getCryptoReadiness);
const mockCoverage = vi.mocked(getCryptoGroupWrapCoverage);
const mockExistingWraps = vi.mocked(listCryptoGroupWrapRecipientSubjects);
const mockWriteWraps = vi.mocked(writeInitialCryptoGroupWraps);
const mockRepairWrap = vi.mocked(createCryptoGroupWrapRepair);
const mockCompose = vi.mocked(composeServerEnvelope);
const mockListMembers = vi.mocked(listAllGroupMembers);
const mockReserve = vi.mocked(reservePreparedMessage);
const mockSenderName = vi.mocked(senderNameForUser);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const FINGERPRINT = "a".repeat(64);
const ENVELOPE = buildPlaintextEnvelope({
  kind: "demo_note",
  subject: "Subject",
  body: "Body",
});
const E2EE_ENVELOPE = encodeContentEnvelope(
  buildEncryptedEnvelopeBody({
    protection: "e2ee",
    suite: MESSAGE_E2EE_SUITE,
    nonce: new Uint8Array(12),
    ciphertext: new Uint8Array([1, 2, 3]),
  }),
);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "team",
      displayName: "Team Room",
      kind: "room",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
    {
      label: "encrypted",
      displayName: "Encrypted Room",
      kind: "room",
      postPolicy: "owners",
      memberVisibility: "owners",
      createPolicy: "users",
    },
  ],
  threads: [{ label: "topic", displayName: "Topic Thread" }],
};

function group(overrides: Partial<MessageGroup> = {}): MessageGroup {
  return {
    id: GROUP_ID,
    label: "team",
    kind: "room",
    displayName: "Team Room",
    contentProtection: "plaintext",
    postPolicy: "members",
    memberVisibility: "members",
    memberLimit: 20,
    membershipVersion: 1,
    role: "owner",
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function formData(
  entries: Record<string, string | string[] | null> = {},
): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (value === null) continue;
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

function createForm(overrides: Record<string, string | string[] | null> = {}) {
  return formData({
    label: "team",
    displayName: "Planning Room",
    contentProtection: "plaintext",
    initialMembers: "peer.user",
    memberLimit: "10",
    clientKey: "client-key-12345678",
    ...overrides,
  });
}

function sendForm(overrides: Record<string, string | string[] | null> = {}) {
  return formData({
    groupId: GROUP_ID,
    subject: "Subject",
    body: "Body",
    contentProtection: "plaintext",
    idempotencyKey: "key-12345678",
    ...overrides,
  });
}

function wrap(overrides: Partial<Record<string, string>> = {}) {
  return {
    groupId: GROUP_ID,
    recipientAuthSub: "sub-peer",
    suite: MESSAGE_E2EE_SUITE,
    recipientFingerprint: FINGERPRINT,
    ephemeralPublicKey: encodeBase64Url(new Uint8Array(32).fill(1)),
    nonce: encodeBase64Url(new Uint8Array(12).fill(2)),
    wrappedKey: encodeBase64Url(new Uint8Array(48).fill(3)),
    createdByAuthSub: "sub-viewer",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockLimits.mockResolvedValue({
    maxGroupMembers: 100,
    maxGroupRecipients: 200,
    maxGroupBatchRecipients: 300,
    maxSyncRecipients: 40,
  });
  mockCatalog.mockReturnValue(catalog);
  mockResolveUsernames.mockResolvedValue({
    resolved: [
      { authSub: "sub-peer", username: "peer.user", displayName: "Peer" },
    ],
    rejected: [],
  } as never);
  mockReadiness.mockReturnValue({
    ready: true,
    readyRecipients: [
      {
        authSub: "sub-viewer",
        identityFingerprint: FINGERPRINT,
        publicIdentityJson: '{"public":"viewer"}',
      },
      {
        authSub: "sub-peer",
        identityFingerprint: "b".repeat(64),
        publicIdentityJson: '{"public":"peer"}',
      },
    ],
    missingAuthSubs: [],
  });
  mockCryptoReadiness.mockReturnValue({
    identity: null,
    backup: null,
    ready: false,
    backupVersion: null,
  });
  mockCoverage.mockReturnValue({
    complete: true,
    present: 2,
    required: 2,
    missingCount: 0,
    staleCount: 0,
  });
  mockExistingWraps.mockReturnValue([]);
  mockListMembers.mockResolvedValue(["sub-viewer", "sub-peer"]);
  mockCompose.mockResolvedValue(ENVELOPE);
  mockReserve.mockImplementation(async (input) => ({
    ok: true,
    requestHash: "h".repeat(64),
    envelopeInput: {
      idempotencyKey: input.idempotencyKey,
      contentProtection: input.contentProtection,
      contentEnvelope: input.contentEnvelope,
      ...(input.notificationPath === undefined
        ? {}
        : { notificationPath: input.notificationPath }),
    },
  }));
  mockSenderName.mockReturnValue("Viewer");
  mockCreateGroup.mockResolvedValue({ group: group(), created: true });
  mockGetGroup.mockResolvedValue({ group: group() });
  mockSendGroup.mockResolvedValue({
    message: makeMessage({ id: "message-new", groupId: GROUP_ID }),
    idempotentReplay: false,
  });
  mockPatchGroup.mockResolvedValue({ group: group({ displayName: "Updated" }) });
  mockDeleteGroup.mockResolvedValue({ group: group({ deletedAt: 2000 }) });
  mockBatchMembers.mockResolvedValue({
    added: 1,
    removed: 1,
    unchanged: 0,
    memberCount: 2,
    membershipVersion: 2,
  });
  mockUpdateRole.mockResolvedValue({
    member: { authSub: "sub-peer", role: "owner", addedAt: 1 },
  });
  mockWriteWraps.mockReturnValue({ inserted: 1, unchanged: 0 });
  mockRepairWrap.mockReturnValue({
    status: "created",
    wrap: { ...wrap(), createdAt: 1000 },
  });
  mockRedirect.mockImplementation(() => {
    const error = new Error("NEXT_REDIRECT") as Error & { digest?: string };
    error.digest = "NEXT_REDIRECT;replace;/messages";
    throw error;
  });
});

describe("createConversationAction", () => {
  it("requires a session, rejects duplicate fields, and validates catalog/clientKey", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await createConversationAction(null, createForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(
      await createConversationAction(null, createForm({ label: ["team", "team"] })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(
      await createConversationAction(null, createForm({ label: "missing" })),
    ).toEqual({ success: false, error: "Choose a configured conversation label." });
    expect(
      await createConversationAction(null, createForm({ clientKey: "bad key" })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    mockResolveUsernames.mockResolvedValueOnce({
      resolved: [],
      rejected: ["missing.user"],
    } as never);
    expect(
      await createConversationAction(null, createForm({ initialMembers: "missing.user" })),
    ).toEqual({ success: false, error: "Some usernames are not available." });
    expect(mockCreateGroup).not.toHaveBeenCalled();
  });

  it("creates a general conversation with validated config and redirects", async () => {
    await expect(
      createConversationAction(null, createForm()),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(mockResolveUsernames).toHaveBeenCalledWith(["peer.user"], {});
    expect(mockCreateGroup).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      {
        label: "team",
        kind: "room",
        displayName: "Planning Room",
        contentProtection: "plaintext",
        postPolicy: "members",
        memberVisibility: "members",
        memberLimit: 10,
        initialMembers: ["sub-peer"],
        clientKey: "client-key-12345678",
      },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/${GROUP_ID}`);
  });

  it("blocks E2EE create until viewer and every initial member are ready", async () => {
    mockCreateGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee" }),
      created: true,
    });
    mockReadiness.mockReturnValueOnce({
      ready: true,
      readyRecipients: [],
      missingAuthSubs: [],
    });
    await expect(
      createConversationAction(null, createForm({ label: "encrypted", contentProtection: "e2ee", displayName: "Encrypted" })),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(mockReadiness).toHaveBeenCalledWith(["sub-viewer", "sub-peer"]);
    expect(mockRedirect).toHaveBeenCalledWith(
      `/messages/${GROUP_ID}?setup=1`,
    );

    mockReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-peer"],
    });
    mockCryptoReadiness.mockReturnValueOnce({
      identity: { authSub: "sub-viewer" },
      backup: { version: 1 },
      ready: true,
      backupVersion: 1,
    } as never);
    expect(
      await createConversationAction(
        null,
        createForm({ label: "encrypted", contentProtection: "e2ee", displayName: "Encrypted" }),
      ),
    ).toEqual({
      success: false,
      error: "One or more conversation participants have not set up end-to-end encryption yet. No messages were sent.",
    });

    mockReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-viewer"],
    });
    expect(
      await createConversationAction(
        null,
        createForm({ label: "encrypted", contentProtection: "e2ee", displayName: "Encrypted" }),
      ),
    ).toEqual({
      success: false,
      error: "Set up end-to-end encryption in Message settings before using encrypted conversations.",
    });
  });

  it("rejects invalid group config and maps service conflicts to clientKey regeneration", async () => {
    expect(
      await createConversationAction(null, createForm({ displayName: "  " })),
    ).toEqual({ success: false, error: "Enter a group name." });
    expect(
      await createConversationAction(null, createForm({ memberLimit: "500" })),
    ).toEqual({
      success: false,
      error: "Member limit cannot exceed 20 for this account.",
    });
    expect(
      await createConversationAction(null, createForm({ contentProtection: "unknown" })),
    ).toEqual({
      success: false,
      error: "Choose an explicit content protection mode (e2ee, managed, plaintext).",
    });

    mockCreateGroup.mockRejectedValueOnce(
      new MessageServiceError({
        source: "message",
        status: 409,
        code: "idempotency_conflict",
      }),
    );
    expect(await createConversationAction(null, createForm())).toEqual({
      success: false,
      error: "This message request changed. Submit again to send it as a new message.",
      regenerateKey: true,
    });
  });
});

describe("sendConversationMessageAction", () => {
  it("requires a session, group id, and valid content form", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(await sendConversationMessageAction(null, sendForm({ groupId: null }))).toEqual({
      success: false,
      error: "Conversation is required.",
    });
    expect(await sendConversationMessageAction(null, sendForm({ subject: "" }))).toEqual({
      success: false,
      error: CONVERSATION_SUBJECT_BODY_ERROR,
    });
    expect(
      await sendConversationMessageAction(null, sendForm({ contentProtection: "other" })),
    ).toEqual({ success: false, error: CONVERSATION_PROTECTION_ERROR });
    expect(
      await sendConversationMessageAction(null, sendForm({ idempotencyKey: "short" })),
    ).toEqual({ success: false, error: CONVERSATION_KEY_ERROR });
    expect(mockGetGroup).not.toHaveBeenCalled();
  });

  it("rejects deleted conversations, non-members, owner-only posting, and protection mismatch", async () => {
    mockGetGroup.mockResolvedValueOnce({
      group: group({ deletedAt: 2000 }),
    });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "This conversation has been deleted.",
    });

    mockGetGroup.mockResolvedValueOnce({ group: group({ role: null }) });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "Only conversation members can send messages.",
    });

    mockGetGroup.mockResolvedValueOnce({
      group: group({ role: "member", postPolicy: "owners" }),
    });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "Only conversation owners can post in this conversation.",
    });

    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "managed" }),
    });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: CONTENT_PROTECTION_MISMATCH_MESSAGE,
    });
    expect(mockCoverage).not.toHaveBeenCalled();
    expect(mockSendGroup).not.toHaveBeenCalled();
  });

  it("rejects server-composed envelopes supplied by clients and sends plaintext/managed via the service", async () => {
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    expect(
      await sendConversationMessageAction(null, sendForm({ contentEnvelope: ENVELOPE })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });

    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "managed" }),
    });
    expect(
      await sendConversationMessageAction(
        null,
        sendForm({ contentProtection: "managed" }),
      ),
    ).toEqual({ success: true, message: "Message sent." });
    expect(mockCompose).toHaveBeenCalledWith({
      protection: "managed",
      payload: { kind: "demo_note", subject: "Subject", body: "Body" },
      groupId: GROUP_ID,
    });
    expect(mockReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        authSub: "sub-viewer",
        route: "message.group.send",
        idempotencyKey: "key-12345678",
        contentProtection: "managed",
        contentEnvelope: ENVELOPE,
        notificationPath: `/messages/${GROUP_ID}`,
        hash: { groupId: GROUP_ID },
      }),
    );
    expect(mockSendGroup).toHaveBeenCalledWith(
      "session-token",
      200,
      GROUP_ID,
      expect.objectContaining({
        contentProtection: "managed",
        senderDisplayName: "Viewer",
      }),
    );
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/${GROUP_ID}`);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox");
  });

  it("rejects missing/invalid E2EE envelopes and incomplete wrap coverage", async () => {
    const e2eeGroup = group({ contentProtection: "e2ee" });
    mockGetGroup.mockResolvedValue({ group: e2eeGroup });
    const e2eeForm = () =>
      sendForm({ contentProtection: "e2ee", contentEnvelope: E2EE_ENVELOPE });

    expect(
      await sendConversationMessageAction(
        null,
        sendForm({ contentProtection: "e2ee" }),
      ),
    ).toEqual({
      success: false,
      error: "No encryption key is available for this account on this device. Restore your encryption identity in Message settings.",
    });
    expect(
      await sendConversationMessageAction(
        null,
        sendForm({ contentProtection: "e2ee", contentEnvelope: "bad envelope" }),
      ),
    ).toEqual({ success: false, error: "The encrypted message envelope is invalid." });

    mockCoverage.mockReturnValueOnce({
      complete: false,
      present: 1,
      required: 2,
      missingCount: 1,
      staleCount: 0,
    });
    expect(await sendConversationMessageAction(null, e2eeForm())).toEqual({
      success: false,
      error:
        "Encrypted conversation key setup is incomplete. Reload and finish encryption setup before sending.",
    });
    expect(mockListMembers).toHaveBeenCalledWith("session-token", "member", GROUP_ID);

    expect(await sendConversationMessageAction(null, e2eeForm())).toEqual({
      success: true,
      message: "Message sent.",
    });
    expect(mockCompose).not.toHaveBeenCalled();
    expect(mockReserve).toHaveBeenCalledWith(
      expect.objectContaining({
        contentProtection: "e2ee",
        contentEnvelope: E2EE_ENVELOPE,
      }),
    );
    expect(mockSendGroup).toHaveBeenCalledWith(
      "session-token",
      200,
      GROUP_ID,
      expect.objectContaining({
        contentProtection: "e2ee",
        contentEnvelope: E2EE_ENVELOPE,
      }),
    );
  });

  it("returns prepared-send conflicts with regenerateKey and maps send failures", async () => {
    mockGetGroup.mockResolvedValue({ group: group() });
    mockReserve.mockResolvedValueOnce({
      ok: false,
      code: "idempotency_conflict",
      message: "Changed",
    });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "Changed",
      regenerateKey: true,
    });
    expect(mockSendGroup).not.toHaveBeenCalled();

    mockReserve.mockResolvedValueOnce({
      ok: false,
      code: "prepared_expired",
      message: "Expired",
    });
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "Expired",
    });

    mockSendGroup.mockRejectedValueOnce(
      new MessageServiceError({
        source: "message",
        status: 409,
        code: "idempotency_conflict",
      }),
    );
    expect(await sendConversationMessageAction(null, sendForm())).toEqual({
      success: false,
      error: "This message request changed. Submit again to send it as a new message.",
      regenerateKey: true,
    });
  });
});

describe("conversation settings and management actions", () => {
  it("updates owner-managed display name, catalog policy, and member limit", async () => {
    expect(await updateConversationSettingsAction(null, formData({ groupId: GROUP_ID }))).toEqual({
      success: false,
      error: "No changes were provided.",
    });
    mockGetGroup.mockResolvedValueOnce({ group: group({ role: "member" }) });
    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, displayName: "Updated" }),
      ),
    ).toEqual({
      success: false,
      error: "Only conversation owners can change settings.",
    });

    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, displayName: " " }),
      ),
    ).toEqual({ success: false, error: "Conversation name is required." });
    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, postPolicy: "owners" }),
      ),
    ).toEqual({
      success: false,
      error: "Posting policy must match the configured label.",
    });
    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, memberLimit: "abc" }),
      ),
    ).toEqual({ success: false, error: "Member limit must be an integer." });
    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, memberLimit: "500" }),
      ),
    ).toEqual({ success: false, error: "Member limit must be between 1 and 20." });

    expect(
      await updateConversationSettingsAction(
        null,
        formData({
          groupId: GROUP_ID,
          displayName: "  Updated Name  ",
          postPolicy: "members",
          memberLimit: "12",
        }),
      ),
    ).toEqual({ success: true, message: "Conversation settings updated." });
    expect(mockPatchGroup).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { displayName: "Updated Name", postPolicy: "members", memberLimit: 12 },
    );
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/${GROUP_ID}`);

    mockGetGroup.mockResolvedValueOnce({
      group: group({ kind: "direct", label: "direct", displayName: "Custom" }),
    });
    expect(
      await updateConversationSettingsAction(
        null,
        formData({ groupId: GROUP_ID, displayName: "   " }),
      ),
    ).toEqual({ success: true, message: "Conversation settings updated." });
    expect(mockPatchGroup).toHaveBeenLastCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { displayName: "Direct conversation" },
    );
  });

  it("deletes owned conversations and redirects to the conversations list", async () => {
    await expect(
      deleteConversationAction(null, formData({ groupId: GROUP_ID })),
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(mockDeleteGroup).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/groups");
    expect(mockRedirect).toHaveBeenCalledWith("/messages");

    mockDeleteGroup.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(
      await deleteConversationAction(null, formData({ groupId: GROUP_ID })),
    ).toEqual({ success: false, error: "The message is no longer available." });
  });

  it("blocks membership changes on E2EE conversations and resolves usernames for batch calls", async () => {
    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee" }),
    });
    expect(
      await addConversationMembersAction(
        null,
        formData({ groupId: GROUP_ID, usernames: "peer.user" }),
      ),
    ).toEqual({ success: false, error: GROUP_MEMBERS_IMMUTABLE_MESSAGE });

    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee" }),
    });
    expect(
      await removeConversationMembersAction(
        null,
        formData({ groupId: GROUP_ID, usernames: "peer.user" }),
      ),
    ).toEqual({ success: false, error: GROUP_MEMBERS_IMMUTABLE_MESSAGE });

    mockGetGroup.mockResolvedValue({ group: group() });
    expect(
      await addConversationMembersAction(
        null,
        formData({ groupId: GROUP_ID, usernames: "peer.user, other.user" }),
      ),
    ).toMatchObject({ success: true });
    expect(mockResolveUsernames).toHaveBeenCalledWith(
      ["peer.user", "other.user"],
      {},
    );
    expect(mockBatchMembers).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { add: ["sub-peer"] },
    );

    mockResolveUsernames.mockResolvedValueOnce({
      resolved: [{ authSub: "sub-viewer", username: "viewer", displayName: "Viewer" }],
      rejected: [],
    } as never);
    expect(
      await removeConversationMembersAction(
        null,
        formData({ groupId: GROUP_ID, usernames: "viewer" }),
      ),
    ).toEqual({ success: false, error: "Some usernames are not available." });
    expect(
      await removeConversationMembersAction(
        null,
        formData({ groupId: GROUP_ID, usernames: "peer.user" }),
      ),
    ).toMatchObject({ success: true });
    expect(mockBatchMembers).toHaveBeenLastCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      { remove: ["sub-peer"] },
    );
  });

  it("resolves member role targets and rejects invalid or unavailable usernames", async () => {
    expect(
      await setConversationMemberRoleAction(
        null,
        formData({ groupId: GROUP_ID, username: "peer.user", role: "admin" }),
      ),
    ).toEqual({
      success: false,
      error: "Conversation, username, and role are required.",
    });
    mockResolveUsernames.mockResolvedValueOnce({
      resolved: [],
      rejected: ["missing"],
    } as never);
    expect(
      await setConversationMemberRoleAction(
        null,
        formData({ groupId: GROUP_ID, username: "missing", role: "owner" }),
      ),
    ).toEqual({ success: false, error: "That username is not available." });

    expect(
      await setConversationMemberRoleAction(
        null,
        formData({ groupId: GROUP_ID, username: "peer.user", role: "owner" }),
      ),
    ).toEqual({ success: true, message: "Member role updated." });
    expect(mockUpdateRole).toHaveBeenCalledWith(
      "session-token",
      { scope: "owned", maxMembers: 20 },
      GROUP_ID,
      "sub-peer",
      "owner",
    );
  });
});

describe("E2EE wrap setup actions", () => {
  it("loads setup context only for active members of E2EE conversations", async () => {
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    expect(await loadGroupWrapSetupContextAction(GROUP_ID)).toEqual({
      ok: false,
      error: "This conversation is not end-to-end encrypted.",
    });
    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee", role: null }),
    });
    expect(await loadGroupWrapSetupContextAction(GROUP_ID)).toEqual({
      ok: false,
      error: "Active membership is required.",
    });

    mockGetGroup.mockResolvedValue({
      group: group({ contentProtection: "e2ee" }),
    });
    mockExistingWraps.mockReturnValueOnce(["sub-viewer"]);
    await expect(loadGroupWrapSetupContextAction(GROUP_ID)).resolves.toEqual({
      ok: true,
      groupId: GROUP_ID,
      groupCreatedAt: 1000,
      members: [
        {
          participantSubject: "sub-viewer",
          publicIdentityJson: '{"public":"viewer"}',
          fingerprint: FINGERPRINT,
          hasWrap: true,
        },
        {
          participantSubject: "sub-peer",
          publicIdentityJson: '{"public":"peer"}',
          fingerprint: "b".repeat(64),
          hasWrap: false,
        },
      ],
      missingSubjects: ["sub-peer"],
      existingWrapCount: 1,
    });
    expect(mockReadiness).toHaveBeenCalledWith(["sub-viewer", "sub-peer"]);

    mockReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-peer"],
    });
    expect(await loadGroupWrapSetupContextAction(GROUP_ID)).toEqual({
      ok: false,
      error:
        "One or more conversation participants have not set up end-to-end encryption yet. No messages were sent.",
    });
  });

  it("submits initial wraps only for an owner with complete readiness", async () => {
    const input = { groupId: GROUP_ID, wraps: [wrap()] };
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: false,
      error: "That content protection mode is not supported for this message.",
    });
    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee", role: "member" }),
    });
    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: false,
      error: "Only a conversation owner can finish initial encryption setup.",
    });

    mockGetGroup.mockResolvedValue({
      group: group({ contentProtection: "e2ee", role: "owner" }),
    });
    mockReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-peer"],
    });
    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: false,
      error:
        "One or more conversation participants have not set up end-to-end encryption yet. No messages were sent.",
    });

    expect(
      await submitInitialGroupWrapsAction({ groupId: GROUP_ID, wraps: [{}] }),
    ).toEqual({ ok: false, error: "invalid wrap groupId" });
    expect(mockWriteWraps).not.toHaveBeenCalled();

    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: true,
      inserted: 1,
      unchanged: 0,
    });
    expect(mockWriteWraps).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      callerAuthSub: "sub-viewer",
      groupCreatorAuthSub: "sub-viewer",
      activeRoster: ["sub-viewer", "sub-peer"],
      wraps: [wrap()],
    });
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/${GROUP_ID}`);

    mockWriteWraps.mockImplementationOnce(() => {
      throw new MessageCryptoStoreError("write_once", "write once");
    });
    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: false,
      error: "write once",
    });
    mockWriteWraps.mockImplementationOnce(() => {
      throw new MessageProtocolError("invalid_wrap", "bad wrap");
    });
    expect(await submitInitialGroupWrapsAction(input)).toEqual({
      ok: false,
      error: "bad wrap",
    });
  });

  it("repairs missing wraps for active members and reports created/unchanged counts", async () => {
    mockGetGroup.mockResolvedValueOnce({ group: group() });
    expect(
      await submitWrapRepairsAction({ groupId: GROUP_ID, wraps: [wrap()] }),
    ).toEqual({
      ok: false,
      error: "That content protection mode is not supported for this message.",
    });
    mockGetGroup.mockResolvedValueOnce({
      group: group({ contentProtection: "e2ee", role: "member" }),
    });
    expect(
      await submitWrapRepairsAction({ groupId: GROUP_ID, wraps: [wrap()] }),
    ).toEqual({ ok: true, created: 1, unchanged: 0 });
    expect(mockRepairWrap).toHaveBeenCalledWith({
      groupId: GROUP_ID,
      callerAuthSub: "sub-viewer",
      recipientAuthSub: "sub-peer",
      wrap: wrap(),
      activeRoster: ["sub-viewer", "sub-peer"],
      callerIsActiveMember: true,
      groupCreatedAt: 1000,
    });

    mockGetGroup.mockResolvedValue({
      group: group({ contentProtection: "e2ee", role: "member" }),
    });
    mockRepairWrap.mockReturnValueOnce({
      status: "unchanged",
      wrap: { ...wrap(), createdAt: 1000 },
    });
    expect(
      await submitWrapRepairsAction({ groupId: GROUP_ID, wraps: [wrap()] }),
    ).toEqual({ ok: true, created: 0, unchanged: 1 });

    mockRepairWrap.mockImplementationOnce(() => {
      throw new MessageCryptoStoreError("stale_state", "old group");
    });
    expect(
      await submitWrapRepairsAction({ groupId: GROUP_ID, wraps: [wrap()] }),
    ).toEqual({ ok: false, error: "old group" });
    expect(
      await submitWrapRepairsAction({ groupId: GROUP_ID, wraps: [] }),
    ).toEqual({ ok: true, created: 0, unchanged: 0 });
  });
});

describe("moderation warning dismissal action", () => {
  it("requires a signed-in session", async () => {
    mockUser.mockResolvedValueOnce(null);
    const data = formData({ warningId: "warning-1" });
    expect(await dismissModerationWarningAction(null, data)).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockAcknowledgeModerationWarning).not.toHaveBeenCalled();
  });

  it("validates the warning id before calling the service", async () => {
    for (const data of [
      formData(),
      formData({ warningId: "" }),
      formData({ warningId: "x".repeat(129) }),
      formData({ warningId: ["w1", "w2"] }),
    ]) {
      expect(await dismissModerationWarningAction(null, data)).toEqual({
        success: false,
        error: WARNING_NOT_ACTIVE_MESSAGE,
      });
    }
    expect(mockAcknowledgeModerationWarning).not.toHaveBeenCalled();
  });

  it("acknowledges the warning and revalidates the messages layout", async () => {
    mockAcknowledgeModerationWarning.mockResolvedValueOnce({ success: true });
    expect(
      await dismissModerationWarningAction(null, formData({ warningId: "warning-1" })),
    ).toEqual({ success: true });
    expect(mockAcknowledgeModerationWarning).toHaveBeenCalledWith("session-token", "warning-1");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");
  });

  it("maps missing warnings and service failures without leaking details", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockAcknowledgeModerationWarning.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(
      await dismissModerationWarningAction(null, formData({ warningId: "warning-1" })),
    ).toEqual({ success: false, error: WARNING_NOT_ACTIVE_MESSAGE });

    mockAcknowledgeModerationWarning.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 0, code: "unavailable" }),
    );
    expect(
      await dismissModerationWarningAction(null, formData({ warningId: "warning-1" })),
    ).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("moderation warning acknowledge failed"),
    );
    warn.mockRestore();
  });
});
