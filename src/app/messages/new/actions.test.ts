import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, findUserByUsername: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    getAddress: vi.fn(),
    sendMessage: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { AuthServiceError, findUserByUsername } from "@/lib/auth-client";
import {
  MessageServiceError,
  getAddress,
  sendMessage,
} from "@/lib/message-client";
import {
  makeAppUser,
  makeDelivery,
  makeIdentity,
  makeMessage,
} from "@/test/message-fixtures";
import {
  AUTH_CONTRACT_MESSAGE,
  AUTH_UNAVAILABLE_MESSAGE,
  FORWARDING_INELIGIBLE_ERROR,
  IDEMPOTENCY_CONFLICT_MESSAGE,
  IDEMPOTENCY_EXPIRED_MESSAGE,
  MESSAGE_NOT_CONFIGURED_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  NOT_FOUND_MESSAGE,
  RECIPIENT_GRAMMAR_ERROR,
  RECIPIENT_UNAVAILABLE_ERROR,
  REQUEST_REJECTED_MESSAGE,
  SEND_TIMEOUT_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  SUBJECT_BODY_ERROR,
  UNRECOGNIZED_MESSAGE,
} from "../error-message";
import { sendMessageAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockLookup = vi.mocked(findUserByUsername);
const mockGetAddress = vi.mocked(getAddress);
const mockSend = vi.mocked(sendMessage);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const MESSAGE_ID = "33333333-3333-4333-8333-333333333333";
const sent = {
  message: makeMessage({ id: MESSAGE_ID }),
  deliveries: [makeDelivery({ recipientAuthSub: "sub-peer" })],
  idempotentReplay: false,
};

function formData(
  overrides: Record<string, string | string[] | null> = {},
): FormData {
  const entries: Record<string, string | string[] | null> = {
    recipient: "peer.user",
    subject: "Subject",
    body: "Body",
    idempotencyKey: "key-12345678",
    ...overrides,
  };
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) data.append(key, item);
    } else {
      data.append(key, value);
    }
  }
  return data;
}

const peer = makeIdentity({ sub: "sub-peer", username: "peer.user", name: "Peer" });

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockLookup.mockResolvedValue(peer);
  mockGetAddress.mockResolvedValue({
    address: "viewer@example.test",
    verified: true,
    forwardToEmail: true,
  });
  mockSend.mockResolvedValue(sent);
});

describe("sendMessageAction", () => {
  it("requires a session", async () => {
    mockUser.mockResolvedValue(null);
    expect(await sendMessageAction(null, formData())).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockLookup).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("validates the recipient username boundary", async () => {
    for (const overrides of [
      { recipient: "" },
      { recipient: "   " },
      { recipient: "ab" },
      { recipient: "bad name" },
      { recipient: ["peer.user", "other.user"] },
      { recipient: null },
    ]) {
      expect(await sendMessageAction(null, formData(overrides))).toEqual({
        success: false,
        error: RECIPIENT_GRAMMAR_ERROR,
      });
    }
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it("validates subject and body code-point limits", async () => {
    for (const overrides of [
      { subject: "" },
      { subject: "😀".repeat(201) },
      { subject: ["a", "b"] },
      { body: "" },
      { body: "a".repeat(65_537) },
      { body: ["a", "b"] },
    ]) {
      expect(await sendMessageAction(null, formData(overrides))).toEqual({
        success: false,
        error: SUBJECT_BODY_ERROR,
      });
    }
    expect(mockLookup).not.toHaveBeenCalled();

    const accepted = await sendMessageAction(
      null,
      formData({ subject: "😀".repeat(200), body: "a".repeat(65_536) }),
    );
    expect(accepted).toBeUndefined();
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it("validates visible idempotency keys and forwarding booleans strictly", async () => {
    for (const overrides of [
      { idempotencyKey: null },
      { idempotencyKey: "1234567" },
      { idempotencyKey: "x".repeat(129) },
      { idempotencyKey: "key 12345678" },
      { idempotencyKey: "key-12345678\n" },
      { idempotencyKey: ["key-12345678", "key-12345679"] },
      { forwardToEmail: ["on", "on"] },
      { forwardToEmail: "yes" },
    ]) {
      expect(await sendMessageAction(null, formData(overrides))).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    expect(mockLookup).not.toHaveBeenCalled();

    await sendMessageAction(
      null,
      formData({ idempotencyKey: "key-12345678", forwardToEmail: "on" }),
    );
    expect(mockSend).toHaveBeenCalledWith(
      "session-token",
      "sub-peer",
      expect.objectContaining({ forwardToEmail: true }),
    );
  });

  it("resolves exact usernames with a case-insensitive post-check and trims input", async () => {
    await sendMessageAction(null, formData({ recipient: "  Peer.User  " }));
    expect(mockLookup).toHaveBeenCalledWith("Peer.User", { timeoutMs: 3_000 });
    expect(mockSend).toHaveBeenCalledWith(
      "session-token",
      "sub-peer",
      {
        subject: "Subject",
        body: "Body",
        idempotencyKey: "key-12345678",
        forwardToEmail: false,
      },
    );
  });

  it("maps unknown, mismatched, empty, banned, inactive, and deleted recipients to one generic error", async () => {
    const outcomes = [
      null,
      makeIdentity({ username: "someone.else" }),
      makeIdentity({ username: "  " }),
      makeIdentity({ bannedUntil: Math.floor(Date.now() / 1000) + 3600 }),
      makeIdentity({ isActive: false }),
      makeIdentity({ deletedAt: "2026-01-01T00:00:00Z" }),
    ];
    for (const outcome of outcomes) {
      mockLookup.mockResolvedValueOnce(outcome);
      expect(await sendMessageAction(null, formData())).toEqual({
        success: false,
        error: RECIPIENT_UNAVAILABLE_ERROR,
      });
    }
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("resolves self to the session subject", async () => {
    mockLookup.mockResolvedValue(
      makeIdentity({ sub: "sub-viewer", username: "viewer", name: "Viewer" }),
    );
    await sendMessageAction(null, formData({ recipient: "viewer" }));
    expect(mockSend).toHaveBeenCalledWith(
      "session-token",
      "sub-viewer",
      expect.objectContaining({ subject: "Subject" }),
    );
  });

  it("maps auth lookup failures by credential type", async () => {
    const cases: Array<[Error, string]> = [
      [new AuthServiceError(503, "unavailable"), AUTH_UNAVAILABLE_MESSAGE],
      [new AuthServiceError(401, "unauthorized"), AUTH_CONTRACT_MESSAGE],
      [new AuthServiceError(429, "rate_limited"), "Too many requests. Try again shortly."],
    ];
    let warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [error, expected] of cases) {
      mockLookup.mockRejectedValueOnce(error);
      expect(await sendMessageAction(null, formData())).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockSend).not.toHaveBeenCalled();
    warn.mockRestore();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    warn.mockRestore();
  });

  it("re-checks forwarding eligibility before sending with forwarding", async () => {
    const ineligible = [
      { address: null, verified: true, forwardToEmail: true },
      { address: "", verified: true, forwardToEmail: true },
      { address: "viewer@example.test", verified: false, forwardToEmail: true },
      { address: "viewer@example.test", verified: true, forwardToEmail: false },
    ];
    for (const state of ineligible) {
      mockGetAddress.mockResolvedValueOnce(state);
      expect(
        await sendMessageAction(null, formData({ forwardToEmail: "on" })),
      ).toEqual({
        success: false,
        error: FORWARDING_INELIGIBLE_ERROR,
      });
    }
    expect(mockSend).not.toHaveBeenCalled();

    mockGetAddress.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(
      await sendMessageAction(null, formData({ forwardToEmail: "on" })),
    ).toEqual({ success: false, error: MESSAGE_UNAVAILABLE_MESSAGE });
  });

  it("does not read address settings when not forwarding", async () => {
    await sendMessageAction(null, formData());
    expect(mockGetAddress).not.toHaveBeenCalled();
  });

  it("redirects to the outbox detail after sending, including replays and admins", async () => {
    expect(await sendMessageAction(null, formData())).toBeUndefined();
    expect(mockRevalidate).toHaveBeenCalledWith("/messages");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/outbox");
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);

    vi.clearAllMocks();
    mockUser.mockResolvedValue(makeAppUser({ role: "admin" }));
    mockToken.mockResolvedValue("admin-session-token");
    mockLookup.mockResolvedValue(peer);
    mockSend.mockResolvedValue({ ...sent, idempotentReplay: true });
    await sendMessageAction(null, formData());
    expect(mockSend).toHaveBeenCalledWith(
      "admin-session-token",
      "sub-peer",
      expect.objectContaining({ idempotencyKey: "key-12345678" }),
    );
    expect(mockRedirect).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
  });

  it("maps send failures and marks conflict/expired for key rotation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string, boolean]> = [
      [
        new MessageServiceError({ source: "message", status: 409, code: "idempotency_conflict" }),
        IDEMPOTENCY_CONFLICT_MESSAGE,
        true,
      ],
      [
        new MessageServiceError({ source: "message", status: 409, code: "idempotency_expired" }),
        IDEMPOTENCY_EXPIRED_MESSAGE,
        true,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 7,
        }),
        "Too many requests. Try again in 7 seconds.",
        false,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 0,
          code: "timeout",
          timedOut: true,
        }),
        SEND_TIMEOUT_MESSAGE,
        false,
      ],
      [
        new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
        MESSAGE_UNAVAILABLE_MESSAGE,
        false,
      ],
      [
        new MessageServiceError({ source: "config", status: 0, code: "not_configured" }),
        MESSAGE_NOT_CONFIGURED_MESSAGE,
        false,
      ],
      [
        new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
        NOT_FOUND_MESSAGE,
        false,
      ],
      [new Error("SECRET detail"), UNRECOGNIZED_MESSAGE, false],
    ];

    for (const [error, expectedError, regenerateKey] of cases) {
      mockSend.mockRejectedValueOnce(error);
      const result = await sendMessageAction(null, formData());
      expect(result).toEqual(
        regenerateKey
          ? { success: false, error: expectedError, regenerateKey: true }
          : { success: false, error: expectedError },
      );
    }
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("SECRET");
    expect(logged).not.toContain("Subject");
    expect(logged).not.toContain("Body");
    expect(logged).not.toContain("peer.user");
    warn.mockRestore();
  });
});
