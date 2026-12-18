import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/media-library", () => ({ deleteLibraryItem: vi.fn() }));
vi.mock("@/lib/media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    readonly body: string;
    readonly timedOut: boolean;
    constructor(status: number, body: string, options: { timedOut?: boolean } = {}) {
      super(`Media service request failed (${status}): ${body}`);
      this.name = "MediaServiceError";
      this.status = status;
      this.body = body;
      this.timedOut = options.timedOut ?? false;
    }
  }
  return { MediaServiceError };
});
vi.mock("@/lib/observability", () => ({ logServerFailure: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { MediaServiceError } from "@/lib/media-client";
import { deleteLibraryItem } from "@/lib/media-library";
import { logServerFailure } from "@/lib/observability";
import { deleteLibraryItemAction } from "./actions";

const HASH = "a".repeat(64);

const mockIsAdmin = vi.mocked(isAdmin);
const mockDeleteLibraryItem = vi.mocked(deleteLibraryItem);
const mockLogFailure = vi.mocked(logServerFailure);
const mockRevalidate = vi.mocked(revalidatePath);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockIsAdmin.mockResolvedValue(true);
});

describe("deleteLibraryItemAction", () => {
  it("rejects unauthorized callers before any media call", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockDeleteLibraryItem).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it("rejects missing and malformed media ids", async () => {
    expect(await deleteLibraryItemAction(null, formData({}))).toEqual({
      success: false,
      error: "Missing media item.",
    });
    expect(await deleteLibraryItemAction(null, formData({ mediaId: "not-a-hash" }))).toEqual({
      success: false,
      error: "Invalid media item.",
    });
    expect(mockDeleteLibraryItem).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });

  it("deletes the item and revalidates the library and asset-detail routes", async () => {
    mockDeleteLibraryItem.mockResolvedValue();
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: true,
    });
    expect(mockDeleteLibraryItem).toHaveBeenCalledWith(HASH);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/asset/[id]", "page");
  });

  it("returns a structured error and logs service failures without action secrets", async () => {
    const failure = new Error("media down");
    mockDeleteLibraryItem.mockRejectedValue(failure);
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "Failed to delete the library item.",
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(mockLogFailure).toHaveBeenCalledWith("library delete", failure);
    expect(mockLogFailure.mock.calls[0]?.[1]).not.toBeInstanceOf(FormData);
    expect(String(mockLogFailure.mock.calls[0]?.[1])).not.toContain("MEDIA_API_TOKEN");
  });

  it("reports an ambiguous timeout without logging or revalidating", async () => {
    mockDeleteLibraryItem.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    expect(await deleteLibraryItemAction(null, formData({ mediaId: HASH }))).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
    expect(mockLogFailure).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
  });
});
