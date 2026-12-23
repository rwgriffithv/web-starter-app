import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({
  getCurrentUser: vi.fn(),
  getSessionToken: vi.fn(),
}));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    updateInboxState: vi.fn(),
    deleteInboxItem: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, getSessionToken } from "@/lib/auth";
import {
  MessageServiceError,
  deleteInboxItem,
  updateInboxState,
} from "@/lib/message-client";
import { makeAppUser } from "@/test/message-fixtures";
import {
  INVALID_STATE_MESSAGE,
  MUTATION_TIMEOUT_MESSAGE,
  NOT_FOUND_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from "../../error-message";
import { deleteInboxAction, setInboxStateAction } from "./actions";

const mockUser = vi.mocked(getCurrentUser);
const mockToken = vi.mocked(getSessionToken);
const mockUpdate = vi.mocked(updateInboxState);
const mockDelete = vi.mocked(deleteInboxItem);
const mockRevalidate = vi.mocked(revalidatePath);
const mockRedirect = vi.mocked(redirect);

const ID = "22222222-2222-4222-8222-222222222222";

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(makeAppUser());
  mockToken.mockResolvedValue("session-token");
  mockUpdate.mockResolvedValue({
    delivery: {
      id: ID,
      messageId: "11111111-1111-4111-8111-111111111111",
      recipientAuthSub: "sub-viewer",
      state: "read",
      createdAt: 1,
      updatedAt: 2,
    },
  });
  mockDelete.mockResolvedValue({ success: true });
});

describe("inbox detail actions", () => {
  it("requires a signed-in session", async () => {
    mockUser.mockResolvedValue(null);
    const data = formData({ id: ID, state: "read" });
    expect(await setInboxStateAction(null, data)).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(await deleteInboxAction(null, data)).toEqual({
      success: false,
      error: SESSION_EXPIRED_MESSAGE,
    });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("rejects malformed ids and disallowed states before calling the service", async () => {
    expect(
      await setInboxStateAction(null, formData({ id: "not-a-uuid", state: "read" })),
    ).toEqual({ success: false, error: NOT_FOUND_MESSAGE });
    expect(
      await setInboxStateAction(null, formData({ id: ID, state: "deleted" })),
    ).toEqual({ success: false, error: INVALID_STATE_MESSAGE });
    expect(
      await setInboxStateAction(null, formData({ id: ID, state: "inbox" })),
    ).toEqual({ success: false, error: INVALID_STATE_MESSAGE });
    expect(
      await deleteInboxAction(null, formData({ id: "bad" })),
    ).toEqual({ success: false, error: NOT_FOUND_MESSAGE });
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it.each(["read", "unread", "archived"] as const)(
    "updates inbox state to %s and revalidates list and detail",
    async (state) => {
      expect(await setInboxStateAction(null, formData({ id: ID, state }))).toEqual({
        success: true,
      });
      expect(mockUpdate).toHaveBeenCalledWith("session-token", ID, state);
      expect(mockRevalidate).toHaveBeenCalledWith("/messages/inbox");
      expect(mockRevalidate).toHaveBeenCalledWith(`/messages/inbox/${ID}`);
    },
  );

  it("maps service failures to the shared messages", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockUpdate.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "invalid_state" }),
    );
    expect(await setInboxStateAction(null, formData({ id: ID, state: "read" }))).toEqual({
      success: false,
      error: INVALID_STATE_MESSAGE,
    });

    mockUpdate.mockRejectedValueOnce(
      new MessageServiceError({
        source: "message",
        status: 0,
        code: "timeout",
        timedOut: true,
      }),
    );
    expect(await setInboxStateAction(null, formData({ id: ID, state: "read" }))).toEqual({
      success: false,
      error: MUTATION_TIMEOUT_MESSAGE,
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("deletes an inbox item and redirects to the inbox after revalidation", async () => {
    await deleteInboxAction(null, formData({ id: ID }));
    expect(mockDelete).toHaveBeenCalledWith("session-token", ID);
    expect(mockRevalidate).toHaveBeenCalledWith("/messages/inbox");
    expect(mockRevalidate).toHaveBeenCalledWith(`/messages/inbox/${ID}`);
    expect(mockRedirect).toHaveBeenCalledWith("/messages/inbox");
  });

  it("does not redirect or revalidate when delete fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mockDelete.mockRejectedValue(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(await deleteInboxAction(null, formData({ id: ID }))).toEqual({
      success: false,
      error: NOT_FOUND_MESSAGE,
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(mockRedirect).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
