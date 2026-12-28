import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ forwardedClientIp: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ confirmAccountToken: vi.fn() }));
vi.mock("@/lib/db", () => ({ markIdentityVerified: vi.fn() }));
vi.mock("@/lib/observability", () => ({ logServerFailure: vi.fn() }));

import { forwardedClientIp } from "@/lib/auth";
import { confirmAccountToken } from "@/lib/auth-client";
import { markIdentityVerified } from "@/lib/db";
import { logServerFailure } from "@/lib/observability";
import { confirmVerification } from "./actions";

const mockConfirm = vi.mocked(confirmAccountToken);
const mockMark = vi.mocked(markIdentityVerified);
const mockForwardedIp = vi.mocked(forwardedClientIp);
const mockLog = vi.mocked(logServerFailure);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockForwardedIp.mockResolvedValue("203.0.113.7");
});

describe("confirmVerification", () => {
  it("confirms the verify purpose, applies the app effect, and reports the username", async () => {
    mockConfirm.mockResolvedValue({ sub: "sub-1", username: "alice", purpose: "verify" });
    expect(await confirmVerification(null, formData({ token: "t1" }))).toEqual({
      success: true,
      username: "alice",
    });
    expect(mockConfirm).toHaveBeenCalledWith("t1", "verify", "203.0.113.7");
    expect(mockMark).toHaveBeenCalledWith("sub-1");
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("returns a generic failure without applying the effect when token confirmation fails", async () => {
    mockConfirm.mockRejectedValue(new Error("invalid_token"));
    expect(await confirmVerification(null, formData({ token: "bad" }))).toEqual({
      success: false,
      error: "This link is invalid or has expired.",
    });
    expect(mockMark).not.toHaveBeenCalled();
    expect(mockLog).not.toHaveBeenCalled();
  });

  it("logs a local write failure after confirmation and asks for a fresh link", async () => {
    const writeError = new Error("disk full");
    mockConfirm.mockResolvedValue({ sub: "sub-1", username: "alice", purpose: "verify" });
    mockMark.mockImplementation(() => {
      throw writeError;
    });
    expect(await confirmVerification(null, formData({ token: "t1" }))).toEqual({
      success: false,
      error: "Verification could not be saved. Request a new verification link.",
    });
    expect(mockLog).toHaveBeenCalledWith("verification confirmation write", writeError);
  });

  it("rejects a missing token without calling the service", async () => {
    expect(await confirmVerification(null, formData({}))).toEqual({
      success: false,
      error: "This link is invalid or has expired.",
    });
    expect(mockConfirm).not.toHaveBeenCalled();
  });
});
