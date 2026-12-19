import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({
  mintCapability: vi.fn(),
}));

import { mintCapability } from "./auth-client";
import {
  MessageCapabilityError,
  mintMessageAddressCapability,
  mintMessageGroupManageCapability,
  mintMessageGroupReadCapability,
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
  it("defaults to max_recipients: 1 for point-to-point sends", async () => {
    await mintMessageSendCapability("session", undefined, { timeoutMs: 10_000 });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_send",
      { max_recipients: 1 },
      undefined,
      { timeoutMs: 10_000 },
    );
    expect(mockMint).toHaveBeenCalledTimes(1);
  });

  it("mints a bounded unified send budget for conversation sends", async () => {
    await mintMessageSendCapability("session", 250);
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_send",
      { max_recipients: 250 },
      undefined,
      {},
    );
  });

  it("rejects out-of-range and fractional budgets before calling auth", async () => {
    for (const budget of [0, -1, 1.5, 1_000_001]) {
      await expect(mintMessageSendCapability("session", budget)).rejects.toBeInstanceOf(
        MessageCapabilityError,
      );
    }
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMessageGroupReadCapability", () => {
  it("mints box none with the requested group scope", async () => {
    await mintMessageGroupReadCapability("session", "all", { timeoutMs: 3_000 });
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_read",
      { box: "none", group_scope: "all" },
      undefined,
      { timeoutMs: 3_000 },
    );
  });

  it("rejects unknown scopes before calling auth", async () => {
    await expect(
      mintMessageGroupReadCapability("session", "both" as "all"),
    ).rejects.toBeInstanceOf(
      MessageCapabilityError,
    );
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMessageGroupManageCapability", () => {
  it("mints scope and max_members for owned groups", async () => {
    await mintMessageGroupManageCapability("session", "owned", 20, { timeoutMs: 5_000 });
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_group_manage",
      { scope: "owned", max_members: 20 },
      undefined,
      { timeoutMs: 5_000 },
    );
  });

  it("rejects unknown scopes and out-of-range member budgets before calling auth", async () => {
    await expect(
      mintMessageGroupManageCapability("session", "member" as "owned", 20),
    ).rejects.toBeInstanceOf(MessageCapabilityError);
    for (const budget of [0, -1, 1.5, 1_000_001]) {
      await expect(
        mintMessageGroupManageCapability("session", "all", budget),
      ).rejects.toBeInstanceOf(MessageCapabilityError);
    }
    expect(mockMint).not.toHaveBeenCalled();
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
