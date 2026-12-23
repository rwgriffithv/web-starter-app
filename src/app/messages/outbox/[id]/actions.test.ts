import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return { ...actual, retryOutboxFanout: vi.fn() };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import { MessageServiceError, retryOutboxFanout } from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import {
  FANOUT_NOT_RETRYABLE_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from "../../error-message";
import { retryFanoutAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockRetry = vi.mocked(retryOutboxFanout);
const mockRevalidate = vi.mocked(revalidatePath);

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

function formData(messageId?: string | string[]): FormData {
  const data = new FormData();
  if (Array.isArray(messageId)) for (const value of messageId) data.append("messageId", value);
  else if (messageId !== undefined) data.append("messageId", messageId);
  return data;
}

function retryResult(state: "pending" | "failed" = "pending") {
  return {
    success: true,
    job: {
      messageId: MESSAGE_ID,
      audienceKind: "group" as const,
      groupId: "g1",
      state,
      membershipVersion: 1,
      targetCount: 1,
      deliveredCount: 0,
      attempts: 0,
      createdAt: 1,
      updatedAt: 1,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockRetry.mockResolvedValue(retryResult());
});

describe("outbox fanout retry action", () => {
  it("requires a session and a valid visible message id", async () => {
    mockUser.mockResolvedValueOnce(null);
    expect(await retryFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    mockToken.mockResolvedValueOnce(null);
    expect(await retryFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    for (const id of [
      undefined,
      "",
      "bad id",
      "bad\nid",
      "x".repeat(129),
      ["a", "b"],
    ] as Array<string | string[] | undefined>) {
      expect(await retryFanoutAction(null, formData(id))).toEqual({
        success: false,
        error: "This fan-out job is not available.",
      });
    }
    expect(mockRetry).not.toHaveBeenCalled();
  });

  it("retries sender-owned fanout and revalidates the outbox detail", async () => {
    expect(await retryFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: true,
      message: "Retry queued; job state is pending.",
    });
    expect(mockRetry).toHaveBeenCalledWith("session-token", MESSAGE_ID);
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/outbox/${MESSAGE_ID}`);
  });

  it("maps non-retryable and unavailable failures safely", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockRetry.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "fanout_not_retryable" }),
    );
    expect(await retryFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: FANOUT_NOT_RETRYABLE_MESSAGE,
    });
    mockRetry.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 503, code: "unavailable" }),
    );
    expect(await retryFanoutAction(null, formData(MESSAGE_ID))).toEqual({
      success: false,
      error: "The message service is unavailable. Try again shortly.",
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
