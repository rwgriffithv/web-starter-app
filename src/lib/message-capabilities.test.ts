import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({
  mintCapability: vi.fn(),
}));

import { mintCapability } from "./auth-client";
import {
  MessageCapabilityError,
  mintMessageBoxCapability,
  mintMessageGroupManageCapability,
  mintMessageGroupReadCapability,
  mintMessageModerationAcknowledgeCapability,
  mintMessageModerationStatusCapability,
  mintMessageNotificationsCapability,
  mintMessageSendCapability,
} from "./message-capabilities";

const mockMint = vi.mocked(mintCapability);
const capability = {
  token: "cap-token",
  jti: "jti",
  expiresAt: 1_900_000_000,
  purpose: "message_box",
  audience: "message",
  sub: "user:sub-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMint.mockResolvedValue(capability);
});

describe("mintMessageBoxCapability", () => {
  it("mints message_box for one box with no TTL override and the operation timeout", async () => {
    const inbox = await mintMessageBoxCapability("session", "inbox", { timeoutMs: 3_000 });
    expect(inbox).toEqual(capability);
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_box",
      { box: "inbox" },
      undefined,
      { timeoutMs: 3_000 },
    );

    await mintMessageBoxCapability("session", "outbox");
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_box",
      { box: "outbox" },
      undefined,
      {},
    );
  });

  it("rejects box both, unknown boxes, and empty session tokens before calling auth", async () => {
    for (const box of ["both", "all", "none"]) {
      await expect(mintMessageBoxCapability("session", box)).rejects.toBeInstanceOf(
        MessageCapabilityError,
      );
    }
    await expect(mintMessageBoxCapability("   ", "inbox")).rejects.toBeInstanceOf(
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
      "message_box",
      { box: "none", group_scope: "all" },
      undefined,
      { timeoutMs: 3_000 },
    );
    await mintMessageGroupReadCapability("session", "member");
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_box",
      { box: "none", group_scope: "member" },
      undefined,
      {},
    );
  });

  it("rejects unknown scopes before calling auth", async () => {
    await expect(
      mintMessageGroupReadCapability("session", "both" as "all"),
    ).rejects.toBeInstanceOf(MessageCapabilityError);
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
      mintMessageGroupManageCapability("session", "all" as "owned", 20),
    ).rejects.toBeInstanceOf(MessageCapabilityError);
    for (const budget of [0, -1, 1.5, 1_000_001]) {
      await expect(
        mintMessageGroupManageCapability("session", "owned", budget),
      ).rejects.toBeInstanceOf(MessageCapabilityError);
    }
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMessageNotificationsCapability", () => {
  it("mints message_notifications with action manage and no TTL override", async () => {
    await mintMessageNotificationsCapability("session", { timeoutMs: 10_000 });
    expect(mockMint).toHaveBeenCalledWith(
      "session",
      "message_notifications",
      { action: "manage" },
      undefined,
      { timeoutMs: 10_000 },
    );
  });
});

describe("mintMessageModerationStatusCapability", () => {
  it("mints message_moderation with action status", async () => {
    const status = await mintMessageModerationStatusCapability("session", { timeoutMs: 2_000 });
    expect(status).toEqual(capability);
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_moderation",
      { action: "status" },
      undefined,
      { timeoutMs: 2_000 },
    );
  });

  it("rejects empty session tokens", async () => {
    await expect(mintMessageModerationStatusCapability("   ")).rejects.toBeInstanceOf(
      MessageCapabilityError,
    );
    expect(mockMint).not.toHaveBeenCalled();
  });
});

describe("mintMessageModerationAcknowledgeCapability", () => {
  it("mints message_moderation with action acknowledge", async () => {
    await mintMessageModerationAcknowledgeCapability("session");
    expect(mockMint).toHaveBeenLastCalledWith(
      "session",
      "message_moderation",
      { action: "acknowledge" },
      undefined,
      {},
    );
  });
});
