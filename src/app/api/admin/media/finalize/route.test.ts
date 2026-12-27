import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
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
  function mediaServiceErrorCode(error: MediaServiceError): string | null {
    try {
      const parsed: unknown = JSON.parse(error.body);
      if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
        const raw = (parsed as { error?: unknown }).error;
        return typeof raw === "string" && raw.length > 0
          ? raw.trim().split(/[\s:]/, 1)[0] ?? null
          : null;
      }
    } catch {
      return null;
    }
    return null;
  }
  return {
    MediaServiceError,
    mediaServiceErrorCode,
    MEDIA_READ_TIMEOUT_MS: 3000,
    mediaReferenceNamespace: vi.fn(() => "web-starter-app"),
    getMediaAsset: vi.fn(),
    getMediaReference: vi.fn(),
    putMediaReference: vi.fn(),
    deleteMedia: vi.fn(),
    deleteMediaReference: vi.fn(),
  };
});
vi.mock("@/lib/media-library", () => ({
  libraryReferenceKey: (assetId: string) => `library:${assetId}`,
}));
vi.mock("@/lib/observability", () => ({
  logOriginRejection: vi.fn(),
  logServerFailure: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import {
  deleteMedia,
  deleteMediaReference,
  getMediaAsset,
  getMediaReference,
  MediaServiceError,
  putMediaReference,
  type MediaMetadata,
  type MediaReferenceResponse,
} from "@/lib/media-client";
import { logServerFailure } from "@/lib/observability";
import { POST } from "./route";

const HASH = "a".repeat(64);
const OTHER = "b".repeat(64);
const TAG = "c".repeat(64);
const TAG_TWO = "d".repeat(64);
const mockAdmin = vi.mocked(isAdmin);
const mockAsset = vi.mocked(getMediaAsset);
const mockReference = vi.mocked(getMediaReference);
const mockPut = vi.mocked(putMediaReference);
const mockDeleteMedia = vi.mocked(deleteMedia);
const mockDeleteReference = vi.mocked(deleteMediaReference);
const mockRevalidate = vi.mocked(revalidatePath);
const mockLogFailure = vi.mocked(logServerFailure);

function request(
  body: unknown = { assetId: HASH, target: "library", visibility: "private" },
  headers: Record<string, string> = {},
) {
  return new Request("http://localhost/api/admin/media/finalize", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function asset(overrides: Record<string, unknown> = {}): MediaMetadata {
  return {
    id: HASH,
    blobId: "c".repeat(64),
    originalName: "photo.png",
    mime: "image/png",
    ext: "png",
    size: 10,
    width: 100,
    height: 50,
    kind: "image",
    visibility: "private",
    createdAt: "",
    referenced: false,
    referencedAt: null,
    unreferencedAt: null,
    ...overrides,
  } as MediaMetadata;
}

function reference(
  options: {
    key?: string;
    assetId?: string;
    asset?: Partial<MediaMetadata>;
    tags?: Array<{ id: string; name: string }>;
  } = {},
): MediaReferenceResponse {
  const assetId = options.assetId ?? HASH;
  const base = asset({ id: assetId, referenced: true, ...options.asset });
  return {
    ref: {
      namespace: "web-starter-app",
      key: options.key ?? `library:${HASH}`,
      assetId,
      payload: {},
      tags: options.tags ?? [],
      createdAt: "",
      updatedAt: "",
    },
    asset: base,
  };
}

function errorResponse(status: number, body: string, timedOut = false): MediaServiceError {
  return new MediaServiceError(status, body, { timedOut });
}

describe("POST /api/admin/media/finalize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockAsset.mockResolvedValue(asset());
    mockReference.mockRejectedValue(new MediaServiceError(404, "reference_not_found"));
    mockPut.mockResolvedValue(reference());
    mockDeleteMedia.mockResolvedValue({ success: true, purged: true });
    mockDeleteReference.mockResolvedValue({ success: true });
  });

  it("requires an admin and same-origin request", async () => {
    mockAdmin.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(401);
    expect(mockAsset).not.toHaveBeenCalled();

    mockAdmin.mockResolvedValue(true);
    const response = await POST(request(undefined, { origin: "https://evil.example" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "cross_origin_request" });
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("rejects malformed bodies, visibility, targets, and tag lists", async () => {
    const bodies: unknown[] = [
      null,
      { assetId: "bad", target: "library", visibility: "private" },
      { assetId: HASH, target: "other", visibility: "private" },
      { assetId: HASH, target: "library" },
      { assetId: HASH, target: "library", visibility: "secret" },
      { assetId: HASH, target: "home", tagIds: null },
      { assetId: HASH, target: "home", tagIds: "bad" },
      { assetId: HASH, target: "home", tagIds: [1] },
      { assetId: HASH, target: "home", tagIds: ["bad"] },
      {
        assetId: HASH,
        target: "home",
        tagIds: Array.from({ length: 33 }, (_, index) =>
          index.toString(16).padStart(64, "0"),
        ),
      },
    ];
    for (const body of bodies) {
      expect((await POST(request(body))).status, JSON.stringify(body)).toBe(400);
    }
    const malformedJson = new Request(
      "http://localhost/api/admin/media/finalize",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{" },
    );
    expect((await POST(malformedJson)).status).toBe(400);
    expect(mockAsset).not.toHaveBeenCalled();
  });

  it("maps a missing asset to 404", async () => {
    mockAsset.mockRejectedValue(new MediaServiceError(404, "asset_not_found"));
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "asset_not_found" });
  });

  describe("library targets", () => {
    it("rejects visibility mismatch and non-library kinds", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      expect((await POST(request())).status).toBe(422);
      mockAsset.mockResolvedValue(asset({ kind: "document" }));
      expect((await POST(request())).status).toBe(422);
      expect(mockPut).not.toHaveBeenCalled();
    });

    it.each([
      ["image", "image/png", "png"],
      ["video", "video/mp4", "mp4"],
      ["audio", "audio/mpeg", "mp3"],
    ])("publishes a %s into the requested visibility with optional tags", async (kind, mime, ext) => {
      mockAsset.mockResolvedValue(asset({ kind, mime, ext, visibility: "public" }));
      const response = await POST(
        request({
          assetId: HASH,
          target: "library",
          visibility: "public",
          tagIds: [TAG],
        }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        key: `library:${HASH}`,
      });
      expect(mockPut).toHaveBeenCalledWith(
        "web-starter-app",
        `library:${HASH}`,
        HASH,
        {},
        [TAG],
      );
      expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
      expect(mockRevalidate).toHaveBeenCalledWith("/admin/media");
    });

    it("writes an empty tag set when tagIds are omitted", async () => {
      mockPut.mockResolvedValue(reference());
      const response = await POST(request());
      expect(response.status).toBe(200);
      expect(mockPut).toHaveBeenCalledWith(
        "web-starter-app",
        `library:${HASH}`,
        HASH,
        {},
        [],
      );
    });

    it("is idempotent when the library reference already points at the asset", async () => {
      mockReference.mockResolvedValue(
        reference({ tags: [{ id: TAG, name: "Hero" }] }),
      );
      const response = await POST(request());
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        key: `library:${HASH}`,
      });
      expect(mockPut).not.toHaveBeenCalled();
      expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
    });

    it("refuses to republish an asset referenced elsewhere", async () => {
      mockAsset.mockResolvedValue(asset({ referenced: true }));
      mockReference.mockResolvedValue(reference({ assetId: OTHER }));
      const response = await POST(request());
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "asset_already_referenced" });
      expect(mockPut).not.toHaveBeenCalled();
    });

    it("deletes the just-uploaded asset when library-reference creation fails", async () => {
      mockPut.mockRejectedValueOnce(new Error("media down"));
      const response = await POST(request());
      expect(response.status).toBe(502);
      expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
      expect(mockRevalidate).not.toHaveBeenCalled();
    });

    it("maps timeout, rate-limit, and stable validation errors without raw bodies or marker content", async () => {
      mockPut.mockRejectedValueOnce(
        errorResponse(0, "secret-marker timeout", true),
      );
      const timeout = await POST(request());
      expect(timeout.status).toBe(504);
      expect(await timeout.json()).toEqual({ error: "finalize_timeout" });

      mockPut.mockRejectedValueOnce(errorResponse(429, '{"error":"rate_limited secret-marker"}'));
      const limited = await POST(request());
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: "rate_limited" });

      mockPut.mockRejectedValueOnce(errorResponse(400, '{"error":"invalid_tag_id secret-marker"}'));
      const invalid = await POST(request());
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ error: "invalid_tag_id" });

      mockPut.mockRejectedValueOnce(errorResponse(500, '{"error":"boom secret-marker"}'));
      const failed = await POST(request());
      expect(failed.status).toBe(502);
      expect(await failed.json()).toEqual({ error: "finalize_failed" });

      expect(mockLogFailure).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ message: expect.stringContaining("secret-marker") }),
      );
      const logged = JSON.stringify(mockLogFailure.mock.calls);
      expect(logged).not.toContain("secret-marker");
      expect(logged).not.toContain("MEDIA_API_TOKEN");
    });
  });

  describe("picker targets", () => {
    it("rejects wrong visibility and disallowed kinds", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "private" }));
      expect(
        (await POST(request({ assetId: HASH, target: "home", tagIds: [] }))).status,
      ).toBe(422);
      mockAsset.mockResolvedValue(asset({ visibility: "private", kind: "audio" }));
      expect(
        (await POST(request({ assetId: HASH, target: "admin", tagIds: [] }))).status,
      ).toBe(422);
      expect(mockPut).not.toHaveBeenCalled();
    });

    it("creates the library entry with tags then writes the target with empty tags", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      mockPut
        .mockResolvedValueOnce(reference({ tags: [{ id: TAG, name: "Hero" }] }))
        .mockResolvedValueOnce(
          reference({ key: "home_background", asset: { visibility: "public" } }),
        );
      const response = await POST(
        request({ assetId: HASH, target: "home", tagIds: [TAG, TAG_TWO] }),
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        success: true,
        key: "home_background",
      });
      expect(mockPut.mock.calls).toEqual([
        ["web-starter-app", `library:${HASH}`, HASH, {}, [TAG, TAG_TWO]],
        ["web-starter-app", "home_background", HASH, {}, []],
      ]);
      expect(mockRevalidate).toHaveBeenCalledWith("/admin/media");
      expect(mockRevalidate).toHaveBeenCalledWith("/admin/media/library");
      expect(mockRevalidate).toHaveBeenCalledWith("/");
      expect(mockRevalidate).toHaveBeenCalledWith("/admin");
    });

    it("is idempotent only when both references match and library tags match", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      mockReference.mockImplementation(async (_ns, key) =>
        key === "home_background"
          ? reference({ key, asset: { visibility: "public" } })
          : reference({
              key: `library:${HASH}`,
              tags: [{ id: TAG, name: "Hero" }],
              asset: { visibility: "public" },
            }),
      );
      const response = await POST(
        request({ assetId: HASH, target: "home", tagIds: [TAG] }),
      );
      expect(response.status).toBe(200);
      expect(mockPut).not.toHaveBeenCalled();

      mockAsset.mockResolvedValue(asset({ visibility: "public", referenced: true }));
      mockReference.mockImplementation(async (_ns, key) =>
        key === "home_background"
          ? reference({ key, asset: { visibility: "public" } })
          : reference({
              key: `library:${HASH}`,
              tags: [],
              asset: { visibility: "public" },
            }),
      );
      const mismatched = await POST(
        request({ assetId: HASH, target: "home", tagIds: [TAG] }),
      );
      expect(mismatched.status).toBe(409);
      expect(mockPut).not.toHaveBeenCalled();
    });

    it("deletes the new asset when library-entry creation fails", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      mockPut.mockRejectedValueOnce(new Error("library write failed"));
      const response = await POST(
        request({ assetId: HASH, target: "home", tagIds: [] }),
      );
      expect(response.status).toBe(502);
      expect(mockPut).toHaveBeenCalledTimes(1);
      expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
      expect(mockDeleteReference).not.toHaveBeenCalled();
    });

    it("rolls back the library entry then the asset when the target write fails", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      mockPut
        .mockResolvedValueOnce(reference({ asset: { visibility: "public" } }))
        .mockRejectedValueOnce(new Error("target write failed"));
      const response = await POST(
        request({ assetId: HASH, target: "home", tagIds: [TAG] }),
      );
      expect(response.status).toBe(502);
      expect(mockDeleteReference).toHaveBeenCalledWith(
        "web-starter-app",
        `library:${HASH}`,
      );
      expect(mockDeleteMedia).toHaveBeenCalledWith(HASH);
      expect(mockPut).toHaveBeenLastCalledWith(
        "web-starter-app",
        "home_background",
        HASH,
        {},
        [],
      );
      expect(mockRevalidate).not.toHaveBeenCalled();
    });

    it("leaves an orphan library entry for explicit removal when cleanup fails", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "private" }));
      mockPut
        .mockResolvedValueOnce(reference())
        .mockRejectedValueOnce(new Error("target write failed"));
      mockDeleteReference.mockRejectedValueOnce(new Error("cleanup failed"));
      const response = await POST(
        request({ assetId: HASH, target: "admin", tagIds: [] }),
      );
      expect(response.status).toBe(502);
      expect(mockDeleteMedia).not.toHaveBeenCalled();
      expect(mockLogFailure).toHaveBeenCalledWith(
        "background finalize cleanup",
        expect.any(Error),
      );
    });

    it("keeps the attempt-created library entry when the target write times out for reconciliation", async () => {
      mockAsset.mockResolvedValue(asset({ visibility: "public" }));
      mockPut
        .mockResolvedValueOnce(reference({ asset: { visibility: "public" } }))
        .mockRejectedValueOnce(errorResponse(0, "media service timeout", true));
      const response = await POST(
        request({ assetId: HASH, target: "home", tagIds: [TAG] }),
      );
      expect(response.status).toBe(504);
      expect(await response.json()).toEqual({ error: "finalize_timeout" });
      expect(mockDeleteReference).not.toHaveBeenCalled();
      expect(mockDeleteMedia).not.toHaveBeenCalled();
      expect(mockRevalidate).not.toHaveBeenCalled();
    });
  });
});
