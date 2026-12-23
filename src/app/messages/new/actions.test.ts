import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    createDirectGroup: vi.fn(),
    sendGroupMessage: vi.fn(),
    getMessageSettings: vi.fn(),
  };
});
vi.mock("@/lib/message-recipients", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-recipients")>();
  return {
    ...actual,
    resolveMessageRecipientUsernames: vi.fn(),
    getE2eeRecipientReadiness: vi.fn(),
  };
});
vi.mock("@/lib/message-crypto-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-crypto-store")>();
  return { ...actual, getCryptoReadiness: vi.fn() };
});
vi.mock("@/lib/message-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-server")>();
  return {
    ...actual,
    composeServerEnvelope: vi.fn(),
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
  createDirectGroup,
  getMessageSettings,
  sendGroupMessage,
} from "@/lib/message-client";
import { makeAppUser, makeMessageSettings } from "@/test/message-fixtures";
import {
  composeServerEnvelope,
  reservePreparedMessage,
  senderNameForUser,
} from "@/lib/message-server";
import {
  getE2eeRecipientReadiness,
  resolveMessageRecipientUsernames,
} from "@/lib/message-recipients";
import { buildPlaintextEnvelope } from "@/lib/message-crypto-protocol";
import { getCryptoReadiness } from "@/lib/message-crypto-store";
import {
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  actionFailure,
} from "../error-message";
import {
  CONVERSATION_KEY_ERROR,
  CONVERSATION_PROTECTION_ERROR,
  CONVERSATION_SUBJECT_BODY_ERROR,
} from "../conversation-form";
import { sendDirectMessageAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockCreateDirect = vi.mocked(createDirectGroup);
const mockSendGroup = vi.mocked(sendGroupMessage);
const mockGetSettings = vi.mocked(getMessageSettings);
const mockResolveRecipients = vi.mocked(resolveMessageRecipientUsernames);
const mockE2eeReadiness = vi.mocked(getE2eeRecipientReadiness);
const mockCryptoReadiness = vi.mocked(getCryptoReadiness);
const mockCompose = vi.mocked(composeServerEnvelope);
const mockReserve = vi.mocked(reservePreparedMessage);
const mockSenderName = vi.mocked(senderNameForUser);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const GROUP_ID = "33333333-3333-4333-8333-333333333333";
const ENVELOPE = buildPlaintextEnvelope({ kind: "demo_note", subject: "Subject", body: "Body" });

function formData(overrides: Record<string, string | string[] | null> = {}): FormData {
  const entries: Record<string, string | string[] | null> = {
    recipients: "peer.user",
    subject: "Subject",
    body: "Body",
    idempotencyKey: "key-12345678",
    contentProtection: "plaintext",
    clientKey: "client-key-12345678",
    ...overrides,
  };
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (value === null) continue;
    if (Array.isArray(value)) for (const item of value) data.append(key, item);
    else data.append(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockGetSettings.mockResolvedValue(makeMessageSettings());
  mockRedirect.mockImplementation(() => {
    const error = new Error("NEXT_REDIRECT") as Error & { digest?: string };
    error.digest = "NEXT_REDIRECT;replace;/messages/conversations";
    throw error;
  });
  mockResolveRecipients.mockResolvedValue({
    resolved: [{ authSub: "sub-peer", display: "peer.user" }],
    rejected: [],
  } as never);
  mockCreateDirect.mockResolvedValue({
    group: {
      id: GROUP_ID,
      label: "direct",
      kind: "direct",
      displayName: "Direct conversation",
      contentProtection: "plaintext",
      postPolicy: "members",
      memberVisibility: "members",
      memberLimit: 2,
      membershipVersion: 1,
      role: "owner",
      createdAt: 1,
      updatedAt: 1,
    },
    created: true,
  });
  mockCompose.mockResolvedValue(ENVELOPE);
  mockReserve.mockResolvedValue({
    ok: true,
    requestHash: "hash",
    envelopeInput: {
      idempotencyKey: "key-12345678",
      contentProtection: "plaintext",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/conversations/${GROUP_ID}`,
    },
  });
  mockSendGroup.mockResolvedValue({
    message: {
      id: "m1",
      sourceApp: "app",
      senderPrincipal: "user:sub-viewer",
      senderKind: "user",
      contentProtection: "plaintext",
      idempotencyKey: "key-12345678",
      createdAt: 1,
    },
    idempotentReplay: false,
  });
  mockSenderName.mockReturnValue("Viewer");
  mockCryptoReadiness.mockReturnValue({
    identity: null,
    backup: null,
    ready: false,
    backupVersion: null,
  });
  mockE2eeReadiness.mockReturnValue({ ready: true, readyRecipients: [], missingAuthSubs: [] });
});

describe("sendDirectMessageAction", () => {
  it("requires a session and rejects legacy form fields", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await sendDirectMessageAction(null, formData())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockCreateDirect).not.toHaveBeenCalled();

    for (const field of ["forwardToEmail", "notifyByEmail", "threadLabel", "threadScope"]) {
      expect(await sendDirectMessageAction(null, formData({ [field]: "on" }))).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
  });

  it("validates recipients, content, explicit protection, and optional fields", async () => {
    for (const recipients of [null, "", " , "]) {
      expect(await sendDirectMessageAction(null, formData({ recipients }))).toEqual({
        success: false,
        error: "Enter at least one recipient.",
      });
    }
    expect(
      await sendDirectMessageAction(null, formData({ subject: "" })),
    ).toEqual({ success: false, error: CONVERSATION_SUBJECT_BODY_ERROR });
    expect(
      await sendDirectMessageAction(null, formData({ contentProtection: "unknown" })),
    ).toEqual({ success: false, error: CONVERSATION_PROTECTION_ERROR });
    expect(
      await sendDirectMessageAction(null, formData({ idempotencyKey: "short" })),
    ).toEqual({ success: false, error: CONVERSATION_KEY_ERROR });
    expect(
      await sendDirectMessageAction(null, formData({ displayName: ["a", "b"] })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(
      await sendDirectMessageAction(null, formData({ clientKey: "bad key" })),
    ).toEqual({ success: false, error: REQUEST_REJECTED_MESSAGE });
    expect(mockResolveRecipients).not.toHaveBeenCalled();

    mockResolveRecipients.mockResolvedValueOnce({ resolved: [], rejected: ["bad"] } as never);
    expect(await sendDirectMessageAction(null, formData())).toEqual({
      success: false,
      error: "Some recipients are not available.",
    });
    expect(mockCreateDirect).not.toHaveBeenCalled();
  });

  it("creates a fresh direct group, reserves content, sends, and redirects", async () => {
    await expect(sendDirectMessageAction(null, formData({ recipients: "peer.user, other.user" }))).rejects.toThrow();
    expect(mockResolveRecipients).toHaveBeenCalledWith(["peer.user", "other.user"]);
    expect(mockCreateDirect).toHaveBeenCalledWith("session-token", expect.any(Number), {
      recipients: ["sub-peer"],
      displayName: "Direct conversation",
      contentProtection: "plaintext",
      clientKey: "client-key-12345678",
    });
    expect(mockCompose).toHaveBeenCalledWith({
      protection: "plaintext",
      payload: { kind: "demo_note", subject: "Subject", body: "Body" },
      groupId: GROUP_ID,
    });
    expect(mockReserve).toHaveBeenCalledWith({
      authSub: "sub-viewer",
      route: "message.direct.create",
      idempotencyKey: "key-12345678",
      contentProtection: "plaintext",
      contentEnvelope: ENVELOPE,
      notificationPath: `/messages/conversations/${GROUP_ID}`,
      hash: { groupId: GROUP_ID },
    });
    expect(mockSendGroup).toHaveBeenCalledWith(
      "session-token",
      expect.any(Number),
      GROUP_ID,
      {
        idempotencyKey: "key-12345678",
        contentProtection: "plaintext",
        contentEnvelope: ENVELOPE,
        notificationPath: `/messages/conversations/${GROUP_ID}`,
        senderDisplayName: "Viewer",
      },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/conversations");
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/conversations/${GROUP_ID}`);
  });

  it("requires viewer and recipient E2EE readiness before creating the group", async () => {
    mockCryptoReadiness.mockReturnValueOnce({
      identity: null,
      backup: null,
      ready: false,
      backupVersion: null,
    });
    mockE2eeReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-peer"],
    });
    expect(
      await sendDirectMessageAction(null, formData({ contentProtection: "e2ee" })),
    ).toEqual({
      success: false,
      error: "Set up end-to-end encryption in Message settings before using encrypted conversations.",
    });
    expect(mockCreateDirect).not.toHaveBeenCalled();

    mockCryptoReadiness.mockReturnValueOnce({
      identity: {} as never,
      backup: {} as never,
      ready: true,
      backupVersion: 1,
    });
    mockE2eeReadiness.mockReturnValueOnce({
      ready: false,
      readyRecipients: [],
      missingAuthSubs: ["sub-peer"],
    });
    expect(
      await sendDirectMessageAction(null, formData({ contentProtection: "e2ee" })),
    ).toEqual({
      success: false,
      error: "One or more recipients have not set up end-to-end encryption yet. No messages were sent.",
    });
    expect(mockCreateDirect).not.toHaveBeenCalled();
  });

  it("redirects to E2EE setup after group creation before any message is sent", async () => {
    mockCryptoReadiness.mockReturnValue({
      identity: {} as never,
      backup: {} as never,
      ready: true,
      backupVersion: 1,
    });
    mockE2eeReadiness.mockReturnValue({ ready: true, readyRecipients: [], missingAuthSubs: [] });
    await expect(
      sendDirectMessageAction(null, formData({ contentProtection: "e2ee" })),
    ).rejects.toThrow();
    expect(mockCreateDirect).toHaveBeenCalledWith("session-token", expect.any(Number), expect.objectContaining({
      contentProtection: "e2ee",
    }));
    expect(mockCompose).not.toHaveBeenCalled();
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockSendGroup).not.toHaveBeenCalled();
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/conversations");
    expect(mockRedirect).toHaveBeenCalledWith(
      `/messages/conversations/${GROUP_ID}?setup=1`,
    );
  });

  it("returns regenerateKey on prepared-send conflict and maps service errors", async () => {
    mockReserve.mockResolvedValueOnce({
      ok: false,
      code: "idempotency_conflict",
      message: "This message request changed in another tab or device. Reload and try again.",
    });
    expect(await sendDirectMessageAction(null, formData())).toEqual({
      success: false,
      error: "This message request changed in another tab or device. Reload and try again.",
      regenerateKey: true,
    });
    expect(mockSendGroup).not.toHaveBeenCalled();

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockSendGroup.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 400, code: "invalid_request" }),
    );
    expect(await sendDirectMessageAction(null, formData())).toEqual({
      success: false,
      error: actionFailure("send message", new MessageServiceError({ source: "message", status: 400, code: "invalid_request" }), "send").error,
    });
    warn.mockRestore();
  });
});
