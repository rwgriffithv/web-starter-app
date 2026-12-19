import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({
  mintCapability: vi.fn(),
}));

import { mintCapability } from "./auth-client";
import {
  MessageCapabilityError,
  mintMessageAddressCapability,
  mintMessageReadCapability,
  mintMessageSendCapability,
} from "./message-capabilities";

const mockMint = vi.mocked(mintCapability);
const capability = {
  token: "cap-token",
  jti: "jti",
  expiresAt: 1_900_000_000,
  purpose: "message_read",
  audience: "message",
  sub: "user:sub-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMint.mockResolvedValue(capability);
});

describe("mintMessageReadCapability", () => {
  it("mints message_read with box inbox or outbox, no TTL override, and the operation timeout", async () => {
    const inbox = await mintMessageReadCapability("session", "inbox", { timeoutMs: 3_000 });
    expect(inbox).toEqual(capability);
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_read",
      { box: "inbox" },
      undefined,
      { timeoutMs: 3_000 },
    );

    await mintMessageReadCapability("session", "outbox");
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_read",
      { box: "outbox" },
      undefined,
      {},
    );
  });

  it("rejects box both and unknown boxes before calling auth", async () => {
    await expect(mintMessageReadCapability("session", "both")).rejects.toBeInstanceOf(
      MessageCapabilityError,
    );
    await expect(mintMessageReadCapability("session", "all")).rejects.toBeInstanceOf(
      MessageCapabilityError,
    );
    expect(mockMint).not.toHaveBeenCalled();
  });

  it("rejects an empty session token before calling auth", async () => {
    await expect(mintMessageReadCapability("   ", "inbox")).rejects.toBeInstanceOf(
      MessageCapabilityError,
    );
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMessageSendCapability", () => {
  it("always mints max_recipients: 1 for point-to-point sends", async () => {
    await mintMessageSendCapability("session", { timeoutMs: 10_000 });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_send",
      { max_recipients: 1 },
      undefined,
      { timeoutMs: 10_000 },
    );
    expect(mockMint).toHaveBeenCalledTimes(1);
  });
});

describe("mintMessageAddressCapability", () => {
  it("mints message_address with action manage and no TTL override", async () => {
    await mintMessageAddressCapability("session", { timeoutMs: 10_000 });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_address",
      { action: "manage" },
      undefined,
      { timeoutMs: 10_000 },
    );
  });
});
