import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  forwardedClientIp: vi.fn(),
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/auth-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth-client")>();
  return { ...actual, updateOwnProfile: vi.fn() };
});
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    putAddress: vi.fn(),
    deleteAddress: vi.fn(),
    setForwarding: vi.fn(),
  };
});
vi.mock("@/lib/app-origin", () => ({ getAppOrigin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { getAppOrigin } from "@/lib/app-origin";
import { forwardedClientIp, getCurrentUser, getSessionToken } from "@/lib/auth";
import { AuthServiceError, updateOwnProfile } from "@/lib/auth-client";
import {
  MessageServiceError,
  deleteAddress,
  putAddress,
  setForwarding,
} from "@/lib/message-client";
import { makeAppUser, makeIdentity } from "@/test/message-fixtures";
import {
  ADDRESS_ERROR,
  AUTH_UNAVAILABLE_MESSAGE,
  DISPLAY_NAME_ERROR,
  EMAIL_DISABLED_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  NOT_FOUND_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
  VERIFICATION_LINK_ERROR,
} from "../error-message";
import {
  removeAddressAction,
  saveAddressAction,
  saveDisplayNameAction,
  setForwardingAction,
} from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockClientIp = vi.mocked(forwardedClientIp);
const mockUpdate = vi.mocked(updateOwnProfile);
const mockGetOrigin = vi.mocked(getAppOrigin);
const mockPutAddress = vi.mocked(putAddress);
const mockDeleteAddress = vi.mocked(deleteAddress);
const mockSetForwarding = vi.mocked(setForwarding);
const mockRevalidate = vi.mocked(revalidatePath);

function formData(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      for (const item of value) data.append(key, item);
    } else {
      data.append(key, value);
    }
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockClientIp.mockResolvedValue("203.0.113.5");
  mockUpdate.mockResolvedValue(makeIdentity({ sub: "sub-viewer", name: "New Name" }));
  mockGetOrigin.mockReturnValue("https://app.example.com");
  mockPutAddress.mockResolvedValue({ success: true });
  mockDeleteAddress.mockResolvedValue({ success: true });
  mockSetForwarding.mockResolvedValue({ success: true, forwardToEmail: true });
});

describe("message settings actions", () => {
  it("requires a signed-in session for every action", async () => {
    mockUser.mockResolvedValue(null);
    const unauthorized = { success: false, error: SESSION_EXPIRED_MESSAGE };
    expect(await saveDisplayNameAction(null, formData({ name: "Name" }))).toEqual(unauthorized);
    expect(await saveAddressAction(null, formData({ address: "a@b.test" }))).toEqual(unauthorized);
    expect(await removeAddressAction(null, formData({}))).toEqual(unauthorized);
    expect(await setForwardingAction(null, formData({ forwardToEmail: "true" }))).toEqual(
      unauthorized,
    );
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockPutAddress).not.toHaveBeenCalled();
    expect(mockDeleteAddress).not.toHaveBeenCalled();
    expect(mockSetForwarding).not.toHaveBeenCalled();
  });

  it("validates display names by trimmed UTF-8 bytes", async () => {
    for (const data of [
      formData({}),
      formData({ name: "   " }),
      formData({ name: ["a", "b"] }),
      formData({ name: "é".repeat(65) }),
      formData({ name: "😀".repeat(33) }),
    ]) {
      expect(await saveDisplayNameAction(null, data)).toEqual({
        success: false,
        error: DISPLAY_NAME_ERROR,
      });
    }
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("updates the auth-owned display name with timeout and forwarded client IP", async () => {
    const name = `  ${"é".repeat(64)}  `;
    expect(await saveDisplayNameAction(null, formData({ name }))).toEqual({
      success: true,
      data: { name: "New Name" },
    });
    expect(mockUpdate).toHaveBeenCalledWith(
      "session-token",
      { name: "é".repeat(64) },
      { timeoutMs: 10_000, clientIp: "203.0.113.5" },
    );
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");

    mockClientIp.mockResolvedValue(undefined);
    mockUpdate.mockResolvedValue(makeIdentity({ name: "😀".repeat(32) }));
    expect(await saveDisplayNameAction(null, formData({ name: "😀".repeat(32) }))).toEqual({
      success: true,
      data: { name: "😀".repeat(32) },
    });
    expect(mockUpdate).toHaveBeenLastCalledWith(
      "session-token",
      { name: "😀".repeat(32) },
      { timeoutMs: 10_000 },
    );
  });

  it("maps auth profile errors without losing validation codes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [new AuthServiceError(400, "name_required"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(400, "name_too_long"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(400, "no_fields_provided"), DISPLAY_NAME_ERROR],
      [new AuthServiceError(401, "session expired"), SESSION_EXPIRED_MESSAGE],
      [new AuthServiceError(429, "rate limited"), "Too many requests. Try again shortly."],
      [new AuthServiceError(503, "unavailable"), AUTH_UNAVAILABLE_MESSAGE],
    ];
    for (const [error, expected] of cases) {
      mockUpdate.mockRejectedValueOnce(error);
      expect(await saveDisplayNameAction(null, formData({ name: "Name" }))).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockRevalidate).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("validates forwarding addresses and builds the verification URL from PUBLIC_ORIGIN", async () => {
    for (const data of [
      formData({}),
      formData({ address: "" }),
      formData({ address: "ab" }),
      formData({ address: "a b@example.test" }),
      formData({ address: "a\nb@example.test" }),
      formData({ address: "a\u0000b@example.test" }),
      formData({ address: `${"a".repeat(250)}@x.test` }),
      formData({ address: ["a@example.test", "b@example.test"] }),
    ]) {
      expect(await saveAddressAction(null, data)).toEqual({
        success: false,
        error: ADDRESS_ERROR,
      });
    }
    expect(mockPutAddress).not.toHaveBeenCalled();

    expect(
      await saveAddressAction(null, formData({ address: "  peer@example.test  " })),
    ).toEqual({ success: true });
    expect(mockPutAddress).toHaveBeenCalledWith("session-token", {
      address: "peer@example.test",
      verificationUrl: "https://app.example.com/messages/settings/confirm",
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");
  });

  it("fails before the service call when PUBLIC_ORIGIN is missing or invalid", async () => {
    mockGetOrigin.mockReturnValue(null);
    expect(await saveAddressAction(null, formData({ address: "peer@example.test" }))).toEqual({
      success: false,
      error: VERIFICATION_LINK_ERROR,
    });
    expect(mockPutAddress).not.toHaveBeenCalled();
  });

  it("maps address and preference service failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [new MessageServiceError({ source: "message", status: 403, code: "email_disabled" }), EMAIL_DISABLED_MESSAGE],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 30,
        }),
        "Too many requests. Try again in 30 seconds.",
      ],
      [
        new MessageServiceError({ source: "message", status: 400, code: "invalid_request" }),
        REQUEST_REJECTED_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 0,
          code: "timeout",
          timedOut: true,
        }),
        MUTATION_TIMEOUT_MESSAGE,
      ],
    ];
    for (const [error, expected] of cases) {
      mockPutAddress.mockRejectedValueOnce(error);
      expect(await saveAddressAction(null, formData({ address: "peer@example.test" }))).toEqual({
        success: false,
        error: expected,
      });
    }

    mockDeleteAddress.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(await removeAddressAction(null, formData({}))).toEqual({
      success: false,
      error: NOT_FOUND_MESSAGE,
    });

    mockSetForwarding.mockRejectedValueOnce(
      new MessageServiceError({
        source: "message",
        status: 0,
        code: "timeout",
        timedOut: true,
      }),
    );
    expect(await setForwardingAction(null, formData({ forwardToEmail: "true" }))).toEqual({
      success: false,
      error: MUTATION_TIMEOUT_MESSAGE,
    });
    warn.mockRestore();
  });

  it("removes the forwarding address", async () => {
    expect(await removeAddressAction(null, formData({}))).toEqual({ success: true });
    expect(mockDeleteAddress).toHaveBeenCalledWith("session-token");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");
  });

  it("validates and updates the forwarding preference boolean", async () => {
    for (const data of [formData({}), formData({ forwardToEmail: "yes" }), formData({ forwardToEmail: ["true", "false"] })]) {
      expect(await setForwardingAction(null, data)).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    expect(mockSetForwarding).not.toHaveBeenCalled();

    expect(await setForwardingAction(null, formData({ forwardToEmail: "false" }))).toEqual({
      success: true,
    });
    expect(mockSetForwarding).toHaveBeenCalledWith("session-token", false);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/new");
  });
});
