import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    confirmAddress: vi.fn(),
    getAddress: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  confirmAddress,
  getAddress,
} from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import {
  INVALID_VERIFICATION_MESSAGE,
  MESSAGE_UNAVAILABLE_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from "../../error-message";
import { confirmAddressAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockConfirm = vi.mocked(confirmAddress);
const mockGetAddress = vi.mocked(getAddress);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

function formData(token?: string | string[]): FormData {
  const data = new FormData();
  if (typeof token === "string") data.append("token", token);
  else if (Array.isArray(token)) {
    for (const item of token) data.append("token", item);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockConfirm.mockResolvedValue({ success: true });
  mockGetAddress.mockResolvedValue({
    address: "peer@example.test",
    verified: true,
    forwardToEmail: true,
  });
});

describe("confirmAddressAction", () => {
  it("requires a signed-in session", async () => {
    mockUser.mockResolvedValue(null);
    expect(await confirmAddressAction(null, formData("token"))).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it.each([
    [formData()],
    [formData("")],
    [formData("x".repeat(1025))],
    [formData(["a", "b"])],
  ])("rejects missing, repeated, or oversized tokens", async (data) => {
    expect(await confirmAddressAction(null, data)).toEqual({
      success: false,
      error: INVALID_VERIFICATION_MESSAGE,
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("passes the exact token and redirects to settings with cleanup", async () => {
    expect(await confirmAddressAction(null, formData(" token "))).toBeUndefined();
    expect(mockConfirm).toHaveBeenCalledWith("session-token", " token ");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/settings/confirm");
    expect(mockRedirect).toHaveBeenCalledWith("/messages/settings?verified=1");
  });

  it("rechecks verified state after invalid_verification or timeout and redirects on success", async () => {
    const invalid = new MessageServiceError({
      source: "message",
      status: 400,
      code: "invalid_verification",
    });
    const timeout = new MessageServiceError({
      source: "message",
      status: 0,
      code: "timeout",
      timedOut: true,
    });
    for (const error of [invalid, timeout]) {
      vi.clearAllMocks();
      mockUser.mockResolvedValue(makeAppUser());
      mockToken.mockResolvedValue("session-token");
      mockConfirm.mockRejectedValueOnce(error);
      mockGetAddress.mockResolvedValueOnce({
        address: "peer@example.test",
        verified: true,
        forwardToEmail: true,
      });
      await confirmAddressAction(null, formData("secret-token"));
      expect(mockGetAddress).toHaveBeenCalledWith("session-token");
      expect(mockRedirect).toHaveBeenCalledWith("/messages/settings?verified=1");
    }
  });

  it("reports the generic invalid-link error when recheck still shows unverified or fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = new MessageServiceError({
      source: "message",
      status: 400,
      code: "invalid_verification",
    });

    mockConfirm.mockRejectedValueOnce(error);
    mockGetAddress.mockResolvedValueOnce({
      address: "peer@example.test",
      verified: false,
      forwardToEmail: false,
    });
    expect(await confirmAddressAction(null, formData("secret-token-1"))).toEqual({
      success: false,
      error: INVALID_VERIFICATION_MESSAGE,
    });
    expect(mockRedirect).not.toHaveBeenCalled();

    mockConfirm.mockRejectedValueOnce(error);
    mockGetAddress.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(await confirmAddressAction(null, formData("secret-token-2"))).toEqual({
      success: false,
      error: INVALID_VERIFICATION_MESSAGE,
    });
    expect(mockRedirect).not.toHaveBeenCalled();

    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("secret-token-1");
    expect(logged).not.toContain("secret-token-2");
    warn.mockRestore();
  });

  it("maps other service failures without a verified recheck", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const cases: Array<[Error, string]> = [
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 12,
        }),
        "Too many requests. Try again in 12 seconds.",
      ],
      [
        new MessageServiceError({ source: "message", status: 400, code: "invalid_request" }),
        REQUEST_REJECTED_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
        MESSAGE_UNAVAILABLE_MESSAGE,
      ],
    ];
    for (const [error, expected] of cases) {
      mockConfirm.mockRejectedValueOnce(error);
      expect(await confirmAddressAction(null, formData("secret-token"))).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockGetAddress).not.toHaveBeenCalled();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("secret-token");
    warn.mockRestore();
  });
});
