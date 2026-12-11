import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteMedia,
  deleteMediaReference,
  getMediaAsset,
  getMediaReference,
  getMediaSettings,
  getMediaStats,
  listMedia,
  listMediaReferences,
  MediaServiceError,
  mediaReferenceNamespace,
  mediaUploadTimeoutMs,
  publicMediaUrl,
  putMediaReference,
  uploadMedia,
} from "./media-client";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  process.env.MEDIA_SERVICE_URL = "http://media.test:8081";
  process.env.MEDIA_API_TOKEN = "test-token";
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  delete process.env.MEDIA_SERVICE_URL;
  delete process.env.MEDIA_API_TOKEN;
  delete process.env.MEDIA_REF_NAMESPACE;
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    id: "a".repeat(64),
    blobId: "b".repeat(64),
    originalName: "x.png",
    mime: "image/png",
    ext: "png",
    size: 3,
    width: 1,
    height: 1,
    kind: "image",
    visibility: "public",
    createdAt: "",
    referenced: true,
    referencedAt: "",
    unreferencedAt: null,
    ...overrides,
  };
}

function referenceResponse(overrides: Record<string, unknown> = {}) {
  return {
    ref: {
      namespace: "web-starter-app",
      key: "home_background",
      assetId: "a".repeat(64),
      payload: { file: "lg.webp" },
      createdAt: "",
      updatedAt: "",
      ...overrides,
    },
    asset: metadata(),
  };
}

const stats = {
  uptimeSeconds: 10,
  counters: {
    requests: 1,
    rateLimited: 2,
    overloaded: 3,
    uploadsCompleted: 4,
    transforms: 5,
  },
  storage: { bytes: 100, media: 2, assets: 3, variants: 4 },
  settings: { max_upload_mb: 100 },
  maintenance: {
    lastRunAt: null,
    lastSuccessAt: "2026-12-10T00:00:00Z",
    runs: 1,
    failures: 0,
    missingFiles: 0,
  },
  pendingFileDeletions: 1,
  references: 2,
  missingFiles: 0,
};

describe("media-client", () => {
  it("builds public media URLs", () => {
    expect(publicMediaUrl("abc", "thumb.avif")).toBe("/media/public/abc/thumb.avif");
  });

  it("defaults the reference namespace and allows an override", () => {
    expect(mediaReferenceNamespace()).toBe("web-starter-app");
    process.env.MEDIA_REF_NAMESPACE = "other-app";
    expect(mediaReferenceNamespace()).toBe("other-app");
  });

  it("reads one asset by id with the service token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata()));
    const result = await getMediaAsset("a".repeat(64));
    expect(result.id).toBe("a".repeat(64));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://media.test:8081/media/api/v1/media/${"a".repeat(64)}`);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
  });

  it("lists references with an exact prefix and pagination", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ items: [referenceResponse()], total: 1, limit: 10, offset: 0 }),
    );
    const result = await listMediaReferences("web-starter-app", "library:", {
      limit: 10,
      offset: 0,
    });
    expect(result.total).toBe(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://media.test:8081/media/api/v1/refs?namespace=web-starter-app&prefix=library%3A&limit=10&offset=0",
    );
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("omits the JSON content-type on body-less requests", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, purged: false }));
    await expect(deleteMedia("abc")).resolves.toEqual({ success: true, purged: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/media/abc");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("parses the full media stats envelope with a bounded signal", async () => {
    fetchMock.mockResolvedValue(jsonResponse(stats));
    await expect(getMediaStats()).resolves.toEqual(stats);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/stats");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("rejects stats without counters", async () => {
    const withoutCounters = { ...stats, counters: undefined };
    fetchMock.mockResolvedValue(jsonResponse(withoutCounters));
    await expect(getMediaStats()).rejects.toThrow("invalid media service response");
  });

  it("rejects stats with a non-numeric storage.bytes", async () => {
    const invalid = { ...stats, storage: { ...stats.storage, bytes: "100" } };
    fetchMock.mockResolvedValue(jsonResponse(invalid));
    await expect(getMediaStats()).rejects.toThrow("invalid media service response");
  });

  it("rejects stats without maintenance", async () => {
    const withoutMaintenance: Record<string, unknown> = { ...stats };
    delete withoutMaintenance.maintenance;
    fetchMock.mockResolvedValue(jsonResponse(withoutMaintenance));
    await expect(getMediaStats()).rejects.toThrow("invalid media service response");
  });

  it("maps a media timeout to a typed service error", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    const error = await getMediaStats().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MediaServiceError);
    expect((error as MediaServiceError).timedOut).toBe(true);
    expect((error as MediaServiceError).message).toContain("media service timeout");
  });

  it("bounds interactive reads to 3 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ settings: {}, definitions: [], variants: [] }))
      .mockResolvedValueOnce(jsonResponse(stats));
    await getMediaSettings();
    await getMediaStats();
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([3_000, 3_000]);
    timeout.mockRestore();
  });

  it("applies a 10-second default to ordinary mutations", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    await putMediaReference("web-starter-app", "home_background", "a".repeat(64), {});
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
  });

  it("maps a malformed JSON body to a typed invalid-response error", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
      text: async () => "",
    });
    await expect(getMediaStats()).rejects.toMatchObject({
      name: "MediaServiceError",
      status: 0,
      message: expect.stringContaining("invalid media service response"),
      timedOut: false,
    });
  });

  it("maps a body-read timeout to a typed timeout error", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      text: async () => "",
    });
    const error = await getMediaStats().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MediaServiceError);
    expect((error as MediaServiceError).timedOut).toBe(true);
    expect((error as MediaServiceError).message).toContain("media service timeout");
  });

  it("keeps the status when a non-2xx body cannot be read", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({}),
      text: async () => {
        throw new Error("body read failed");
      },
    });
    await expect(getMediaStats()).rejects.toMatchObject({
      name: "MediaServiceError",
      status: 503,
      body: "response body unreadable",
    });
  });

  it("treats an absent asset or reference delete as success", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));
    await expect(deleteMedia("missing")).resolves.toEqual({ success: true, purged: false });
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not_found" }, 404));
    await expect(deleteMediaReference("ns", "key")).resolves.toEqual({ success: true });
  });

  it("derives an upload budget at least as large as the server floor", () => {
    expect(mediaUploadTimeoutMs(100)).toBe(600_000);
    expect(mediaUploadTimeoutMs(1000)).toBeGreaterThan(600_000);
  });

  it("sends an explicit upload budget", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata()));
    await uploadMedia(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          controller.close();
        },
      }),
      {
        filename: "x.png",
        contentType: "image/png",
        visibility: "public",
        timeoutMs: 1234,
      },
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads a reference with encoded path segments", async () => {
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    const result = await getMediaReference("my app", "home/background");
    expect(result.ref.assetId).toBe("a".repeat(64));
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("http://media.test:8081/media/api/v1/refs/my%20app/home%2Fbackground");
  });

  it("writes a reference with an opaque payload", async () => {
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    await putMediaReference("web-starter-app", "home_background", "a".repeat(64), {
      alt: "Logo",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://media.test:8081/media/api/v1/refs/web-starter-app/home_background",
    );
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      assetId: "a".repeat(64),
      payload: { alt: "Logo" },
    });
  });

  it("deletes a reference idempotently", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await deleteMediaReference("web-starter-app", "home_background");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://media.test:8081/media/api/v1/refs/web-starter-app/home_background",
    );
    expect(init.method).toBe("DELETE");
  });

  it("rejects malformed reference responses", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ref: { namespace: "x" }, asset: metadata() }));
    await expect(getMediaReference("app", "key")).rejects.toThrow("invalid media service response");
  });

  it("returns the configured variant ladder with the settings", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        settings: { max_upload_mb: 100 },
        definitions: [],
        variants: [{ name: "lg", width: 1920 }],
      }),
    );
    const settings = await getMediaSettings();
    expect(settings.variants).toEqual([{ name: "lg", width: 1920 }]);
  });

  it("builds list query parameters", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ items: [], limit: 10, offset: 0 }));
    await listMedia({ limit: 10, kind: "image", visibility: "public" });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("http://media.test:8081/media/api/v1/media?limit=10&kind=image&visibility=public");
  });

  it("parses asset ids and lifecycle fields on upload", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ referenced: false, referencedAt: null })));
    const media = await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
    });
    expect(media.id).toBe("a".repeat(64));
    expect(media.blobId).toBe("b".repeat(64));
    expect(media.referenced).toBe(false);
    expect(media.referencedAt).toBeNull();
  });

  it("encodes the filename as base64url for the media service", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ originalName: "测试.png" })));
    await uploadMedia(new ReadableStream(), {
      filename: "测试.png",
      contentType: "image/png",
      visibility: "public",
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["x-filename-b64"]).toBe(
      Buffer.from("测试.png", "utf8").toString("base64url"),
    );
    expect(headers["x-filename"]).toBeUndefined();
  });

  it("rejects metadata without a blob id", async () => {
    const payload = metadata();
    delete (payload as Record<string, unknown>).blobId;
    fetchMock.mockResolvedValue(jsonResponse(payload));
    await expect(
      uploadMedia(new ReadableStream(), {
        filename: "x.png",
        contentType: "image/png",
        visibility: "public",
      }),
    ).rejects.toThrow("invalid media service response");
  });

  it("surfaces service errors", async () => {
    fetchMock.mockResolvedValue(new Response("nope", { status: 401 }));
    await expect(getMediaAsset("abc")).rejects.toThrow("401");
  });

  it("requires a token", async () => {
    delete process.env.MEDIA_API_TOKEN;
    await expect(listMedia()).rejects.toThrow("MEDIA_API_TOKEN");
  });
});
