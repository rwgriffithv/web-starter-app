import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getCurrentUser: vi.fn(), isAdmin: vi.fn() }));
vi.mock("@/lib/message-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/message-client")>();
  return {
    ...actual,
    replaceModerationLexicon: vi.fn(),
    revokeModerationWarning: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import {
  MessageServiceError,
  replaceModerationLexicon,
  revokeModerationWarning,
} from "@/lib/message-client";
import {
  INVALID_LEXICON_MESSAGE,
  LEXICON_CONFLICT_MESSAGE,
  NOT_FOUND_MESSAGE,
  REQUEST_REJECTED_MESSAGE,
  WARNING_NOT_ACTIVE_MESSAGE,
} from "@/app/messages/error-message";
import {
  revokeModerationWarningAction,
  saveModerationBlockWordsAction,
} from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockGetCurrentUser = vi.mocked(getCurrentUser);
const mockReplaceLexicon = vi.mocked(replaceModerationLexicon);
const mockRevokeWarning = vi.mocked(revokeModerationWarning);
const mockRevalidate = vi.mocked(revalidatePath);

const actor = {
  sub: "admin-sub",
  username: "admin",
  bannedUntil: null,
  banReason: null,
  name: "Admin",
  role: "admin" as const,
  createdAt: "2026-01-01T00:00:00Z",
};

const lexicon = {
  revision: 3,
  updatedAt: 1_700_000_000,
  terms: ["badword", "rude"],
};

function formData(entries: Array<[string, string | File]> = []): FormData {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
  mockGetCurrentUser.mockResolvedValue(actor);
  mockReplaceLexicon.mockResolvedValue(lexicon);
  mockRevokeWarning.mockResolvedValue({
    warning: {
      id: "warning-1",
      reason: "Manual",
      issuedBy: "admin:admin-sub",
      createdAt: 1_700_000_000,
      revokedAt: 1_700_000_100,
      revokedBy: "admin:admin-sub",
    },
  });
});

describe("moderation admin block-word action", () => {
  it("requires an authenticated admin", async () => {
    mockIsAdmin.mockResolvedValue(false);
    const data = formData([
      ["expectedRevision", "2"],
      ["terms", "[]"],
    ]);
    expect(await saveModerationBlockWordsAction(null, data)).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    mockIsAdmin.mockResolvedValue(true);
    mockGetCurrentUser.mockResolvedValueOnce(null);
    expect(await saveModerationBlockWordsAction(null, data)).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockReplaceLexicon).not.toHaveBeenCalled();
  });

  it("strictly validates form fields before calling the service", async () => {
    const validTerms = "alpha\nbeta";
    const invalid: FormData[] = [
      formData(),
      formData([["expectedRevision", "2"]]),
      formData([["terms", validTerms]]),
      formData([
        ["expectedRevision", "0"],
        ["terms", validTerms],
      ]),
      formData([
        ["expectedRevision", "abc"],
        ["terms", validTerms],
      ]),
      formData([
        ["expectedRevision", "1.5"],
        ["terms", validTerms],
      ]),
      formData([
        ["expectedRevision", "2"],
        ["terms", validTerms],
        ["extra", "x"],
      ]),
      formData([
        ["expectedRevision", "2"],
        ["terms", validTerms],
        ["terms", validTerms],
      ]),
      formData([
        ["expectedRevision", "2"],
        ["terms", new File(["[]"], "terms.txt")],
      ]),
    ];
    for (const data of invalid) {
      expect(await saveModerationBlockWordsAction(null, data)).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    expect(
      await saveModerationBlockWordsAction(
        null,
        formData([
          ["expectedRevision", "2"],
          ["terms", Array.from({ length: 5001 }, (_, i) => `word${i}`).join("\n")],
        ]),
      ),
    ).toEqual({ success: false, error: INVALID_LEXICON_MESSAGE });
    expect(mockReplaceLexicon).not.toHaveBeenCalled();
  });

  it("replaces the block-word list with CAS revision, actor, and revalidates", async () => {
    const terms = ["alpha", "beta"];
    expect(
      await saveModerationBlockWordsAction(
        null,
        formData([
          ["$ACTION_ID_abc", "ignored"],
          ["expectedRevision", "2"],
          ["terms", "\n  alpha  \r\n\r\nbeta\n"],
        ]),
      ),
    ).toEqual({ success: true });
    expect(mockReplaceLexicon).toHaveBeenCalledWith({
      expectedRevision: 2,
      terms,
      actorAuthSub: "admin-sub",
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/moderation");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/users");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages");
  });

  it("maps service conflicts, validation, and rate-limit failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = formData([
      ["expectedRevision", "2"],
      ["terms", "[]"],
    ]);
    const cases: Array<[MessageServiceError, string]> = [
      [
        new MessageServiceError({ source: "message", status: 409, code: "lexicon_conflict" }),
        LEXICON_CONFLICT_MESSAGE,
      ],
      [
        new MessageServiceError({ source: "message", status: 400, code: "invalid_lexicon" }),
        INVALID_LEXICON_MESSAGE,
      ],
      [
        new MessageServiceError({
          source: "message",
          status: 429,
          code: "rate_limited",
          retryAfterSeconds: 4,
        }),
        "Too many requests. Try again in 4 seconds.",
      ],
    ];
    for (const [error, expected] of cases) {
      mockReplaceLexicon.mockRejectedValueOnce(error);
      expect(await saveModerationBlockWordsAction(null, data)).toEqual({
        success: false,
        error: expected,
      });
    }
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("moderation lexicon save failed: source=message status=409 code=lexicon_conflict"),
    );
    warn.mockRestore();
  });
});

describe("moderation admin warning revoke action", () => {
  it("requires an authenticated admin", async () => {
    mockIsAdmin.mockResolvedValue(false);
    const data = formData([
      ["sub", "target-sub"],
      ["warningId", "warning-1"],
    ]);
    expect(await revokeModerationWarningAction(null, data)).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    mockIsAdmin.mockResolvedValue(true);
    mockGetCurrentUser.mockResolvedValueOnce(null);
    expect(await revokeModerationWarningAction(null, data)).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockRevokeWarning).not.toHaveBeenCalled();
  });

  it("validates target fields and submits actor metadata", async () => {
    for (const data of [
      formData(),
      formData([["sub", "target-sub"]]),
      formData([
        ["sub", "target-sub"],
        ["warningId", ""],
      ]),
      formData([
        ["sub", "target-sub"],
        ["warningId", "x".repeat(129)],
      ]),
      formData([
        ["sub", "target-sub"],
        ["warningId", "w1"],
        ["warningId", "w2"],
      ]),
    ]) {
      expect(await revokeModerationWarningAction(null, data)).toEqual({
        success: false,
        error: REQUEST_REJECTED_MESSAGE,
      });
    }
    expect(mockRevokeWarning).not.toHaveBeenCalled();

    expect(
      await revokeModerationWarningAction(
        null,
        formData([
          ["sub", "target-sub"],
          ["warningId", "warning-1"],
        ]),
      ),
    ).toEqual({ success: true });
    expect(mockRevokeWarning).toHaveBeenCalledWith("target-sub", "warning-1", {
      actorAuthSub: "admin-sub",
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/messages/moderation");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/users");
    expect(mockRevalidate).toHaveBeenCalledWith("/messages", "layout");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin");
  });

  it("maps inactive, missing, and unavailable warnings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = formData([
      ["sub", "target-sub"],
      ["warningId", "warning-1"],
    ]);
    mockRevokeWarning.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 409, code: "warning_not_active" }),
    );
    expect(await revokeModerationWarningAction(null, data)).toEqual({
      success: false,
      error: WARNING_NOT_ACTIVE_MESSAGE,
    });
    mockRevokeWarning.mockRejectedValueOnce(
      new MessageServiceError({ source: "message", status: 404, code: "not_found" }),
    );
    expect(await revokeModerationWarningAction(null, data)).toEqual({
      success: false,
      error: NOT_FOUND_MESSAGE,
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("moderation warning revoke failed"),
    );
    warn.mockRestore();
  });
});
