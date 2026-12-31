import { describe, expect, it } from "vitest";
import { ApiError, normalizeOutboxDetailData } from "./api";

function outboxPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    configured: true,
    catalog: { groups: [], threads: [] },
    groupDeleted: true,
    detail: {
      message: {
        id: "msg-1",
        sourceApp: "app",
        senderPrincipal: "user",
        senderKind: "user",
        contentProtection: "e2ee",
        idempotencyKey: "idem-msg-1",
        contentEnvelope: "ciphertext",
        createdAt: 1_700_000_000,
        groupId: "group-1",
      },
      deliveries: [],
      group: {
        id: "group-1",
        label: "general",
        displayName: "General",
        contentProtection: "e2ee",
        postPolicy: "members",
        memberVisibility: "members",
      },
      recipientLimit: 1,
      deliveriesHasMore: false,
    },
    labels: {},
    ownWrap: null,
    ...overrides,
  };
}

describe("outbox detail groupDeleted parser", () => {
  it("requires and preserves the always-present groupDeleted boolean", async () => {
    await expect(
      normalizeOutboxDetailData(outboxPayload({ groupDeleted: true })),
    ).resolves.toMatchObject({ groupDeleted: true });
    await expect(
      normalizeOutboxDetailData(outboxPayload({ groupDeleted: false })),
    ).resolves.toMatchObject({ groupDeleted: false });
  });

  it("rejects missing or non-boolean groupDeleted values", async () => {
    const missing = outboxPayload();
    delete missing.groupDeleted;
    for (const payload of [
      missing,
      outboxPayload({ groupDeleted: "true" }),
      outboxPayload({ groupDeleted: 1 }),
      outboxPayload({ groupDeleted: null }),
    ]) {
      await expect(normalizeOutboxDetailData(payload)).rejects.toMatchObject({
        name: "ApiError",
        status: 502,
        code: "invalid_response",
      });
      await expect(normalizeOutboxDetailData(payload)).rejects.toBeInstanceOf(ApiError);
    }
  });
});
