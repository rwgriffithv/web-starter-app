import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return { ...actual, retryFanoutJob: vi.fn() };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { MessageServiceError, retryFanoutJob } from "@/lib/message-client";
import { FANOUT_NOT_RETRYABLE_MESSAGE } from "@/app/messages/error-message";
import { retryFailedFanoutAction } from "./actions";

const mockAdmin = vi.mocked(isAdmin);
const mockRetry = vi.mocked(retryFanoutJob);
const mockRevalidate = vi.mocked(revalidatePath);

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

function formData(messageId?: string): FormData {
  const data = new FormData();
  if (messageId !== undefined) data.append("messageId", messageId);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAdmin.mockResolvedValue(true);
  mockRetry.mockResolvedValue({
    success: true,
    job: {
      messageId: MESSAGE_ID,
      audienceKind: "group",
      groupId: "g1",
      state: "pending",
      membershipVersion: 1,
      targetCount: 1,
      deliveredCount: 0,
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    },
  });
});

describe("admin failed fanout retry action", () => {
  it("requires an admin and validates the message id", async () => {
    mockAdmin.mockResolvedValueOnce(false);
    expect(await retryFailedFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    for (const id of [undefined, "", "bad id", "has\nnewline", "x".repeat(129)]) {
      expect(await retryFailedFanoutAction(null, formData(id))).toEqual({
        success: false,
        error: "This fan-out job is not available.",
      });
    }
    expect(mockRetry).not.toHaveBeenCalled();
  });

  it("retries with admin failure context and revalidates both pages", async () => {
    expect(await retryFailedFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: true,
      message: "Retry queued; job state is pending.",
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/groups");
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRetry.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "fanout_not_retryable" }),
    );
    expect(await retryFailedFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: FANOUT_NOT_RETRYABLE_MESSAGE,
    });
    mockRetry.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 403, code: "forbidden" }),
    );
    expect(await retryFailedFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: "The message service rejected the app credentials.",
    });
    warn.mockRestore();
  });
});
