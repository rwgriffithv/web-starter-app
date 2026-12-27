import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMediaTag,
  deleteMedia,
  deleteMediaReference,
  deleteMediaTag,
  getMediaAsset,
  getMediaManifest,
  getMediaManifests,
  getMediaReference,
  getMediaSettings,
  getMediaStats,
  getMediaTag,
  isMediaManifest,
  isMediaTag,
  listMediaReferences,
  listMediaTags,
  MediaServiceError,
  mediaReferenceNamespace,
  mediaServiceErrorCode,
  mediaUploadTimeoutMs,
  publicMediaUrl,
  putMediaReference,
  renameMediaTag,
  replaceMediaReferenceTags,
  uploadMedia,
  type MediaManifest,
} from "./media-client";

const fetchMock = vi.fn();
const HASH = "a".repeat(64);
const BLOB = "b".repeat(64);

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
    id: HASH,
    blobId: BLOB,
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
      assetId: HASH,
      payload: {},
      tags: [],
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
  storage: {
    bytes: 100,
    media: 2,
    assets: 3,
    derivatives: { pending: 4, running: 5, ready: 6, failed: 7, bytes: 8 },
  },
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

function imageManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "photo.png",
    kind: "image",
    mime: "image/png",
    ext: "png",
    size: 1000,
    width: 800,
    height: 600,
    durationMs: null,
    image: {
      formats: [
        {
          format: "avif",
          mime: "image/avif",
          files: [
            { file: "sm.avif", width: 640, height: 480, size: null },
            { file: "lg.avif", width: 800, height: 600, size: 12 },
          ],
        },
        {
          format: "webp",
          mime: "image/webp",
          files: [
            { file: "sm.webp", width: 640, height: 480, size: null },
            { file: "lg.webp", width: 800, height: 600, size: null },
          ],
        },
        {
          format: "jpg",
          mime: "image/jpeg",
          files: [
            { file: "sm.jpg", width: 640, height: 480, size: null },
            { file: "lg.jpg", width: 800, height: 600, size: 20 },
          ],
        },
      ],
    },
    ...overrides,
  };
}

function videoManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  const posterFile = (format: "avif" | "webp" | "jpg") => ({
    file: `poster.${format}`,
    width: 800,
    height: 450,
    size: format === "avif" ? 5 : format === "webp" ? 6 : 7,
  });
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "clip.mp4",
    kind: "video",
    mime: "video/mp4",
    ext: "mp4",
    size: 5000,
    width: 1280,
    height: 720,
    durationMs: 5000,
    poster: {
      formats: [
        { format: "avif", mime: "image/avif", files: [posterFile("avif")] },
        { format: "webp", mime: "image/webp", files: [posterFile("webp")] },
        { format: "jpg", mime: "image/jpeg", files: [posterFile("jpg")] },
      ],
    },
    video: [
      {
        variant: "av1",
        file: "av1.webm",
        format: "webm",
        mime: "video/webm",
        videoCodec: "av1",
        audioCodec: "opus",
        width: null,
        height: null,
        durationMs: null,
        size: null,
        status: "pending",
      },
      {
        variant: "h264",
        file: "h264.mp4",
        format: "mp4",
        mime: "video/mp4",
        videoCodec: "h264",
        audioCodec: "aac",
        width: 1280,
        height: 720,
        durationMs: 5000,
        size: 1234,
        status: "ready",
      },
    ],
    ...overrides,
  };
}

function audioManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "track.mp3",
    kind: "audio",
    mime: "audio/mpeg",
    ext: "mp3",
    size: 2000,
    width: null,
    height: null,
    durationMs: 10000,
    audio: [
      {
        variant: "opus",
        file: "opus.opus",
        format: "opus",
        mime: "audio/ogg",
        codec: "opus",
        durationMs: 10000,
        size: 800,
        status: "ready",
      },
      {
        variant: "aac",
        file: "aac.m4a",
        format: "m4a",
        mime: "audio/mp4",
        codec: "aac",
        durationMs: null,
        size: null,
        status: "running",
      },
    ],
    ...overrides,
  };
}

function documentManifest(overrides: Partial<MediaManifest> = {}): MediaManifest {
  return {
    assetId: HASH,
    blobId: BLOB,
    originalName: "doc.pdf",
    kind: "document",
    mime: "application/pdf",
    ext: "pdf",
    size: 42,
    width: null,
    height: null,
    durationMs: null,
    ...overrides,
  };
}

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
    const result = await getMediaAsset(HASH);
    expect(result.id).toBe(HASH);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://media.test:8081/media/api/v1/media/${HASH}`);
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

  it("fetches and guards one plan-derived manifest with a read timeout", async () => {
    const manifest = imageManifest();
    fetchMock.mockResolvedValue(jsonResponse(manifest));
    await expect(getMediaManifest(HASH)).resolves.toEqual(manifest);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://media.test:8081/media/api/v1/manifests/${HASH}`);
    expect(init.method).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fetches manifests in a bounded batch request and returns items", async () => {
    const first = imageManifest();
    const second = documentManifest({ assetId: BLOB });
    fetchMock.mockResolvedValue(jsonResponse({ items: [second, first] }));
    await expect(getMediaManifests([HASH, BLOB])).resolves.toEqual([second, first]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/manifests");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ assetIds: [HASH, BLOB] });
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("skips the network for an empty manifest batch and chunks lists over 256", async () => {
    await expect(getMediaManifests([])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    const ids = Array.from({ length: 257 }, (_, index) =>
      index.toString(16).padStart(64, "0"),
    );
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ items: [imageManifest({ assetId: ids[0]! })] }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ items: [imageManifest({ assetId: ids[256]! })] }),
      );
    const result = await getMediaManifests(ids);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(2);
    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(secondInit.body as string)).toEqual({ assetIds: [ids[256]!] });
  });

  it("rejects malformed manifest payloads across kinds and enum contracts", async () => {
    const cases: unknown[] = [
      null,
      { ...imageManifest(), image: undefined },
      { ...imageManifest(), assetId: "bad" },
      { ...imageManifest(), kind: "other" },
      imageManifest({
        image: {
          formats: [
            { format: "webp", mime: "image/webp", files: [{ file: "sm.webp", width: 640, height: 480, size: null }] },
            { format: "avif", mime: "image/avif", files: [{ file: "sm.avif", width: 640, height: 480, size: null }] },
            { format: "jpg", mime: "image/jpeg", files: [{ file: "sm.jpg", width: 640, height: 480, size: null }] },
          ],
        },
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format) => ({
            ...format,
            files: [{ file: format.files[0]!.file, width: 640, height: 480, size: -1 }],
          })),
        },
      }),
      { ...imageManifest(), image: null },
      { ...videoManifest(), video: undefined },
      videoManifest({
        video: videoManifest().video!.map((entry) =>
          entry.variant === "h264" ? { ...entry, size: null } : entry,
        ),
      }),
      videoManifest({
        video: [videoManifest().video![1]!, videoManifest().video![0]!],
      }),
      videoManifest({
        video: videoManifest().video!.map((entry) =>
          entry.variant === "h264" ? { ...entry, audioCodec: null } : entry,
        ),
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format) => ({
            ...format,
            files: [{ ...format.files[0]!, file: `poster.${format.format}` }],
          })),
        },
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format) => ({
            ...format,
            files: [{ ...format.files[0]!, file: `SM.${format.format}` }],
          })),
        },
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format) => ({
            ...format,
            files: [{ ...format.files[0]!, file: `bad.name.${format.format}` }],
          })),
        },
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format, index) => ({
            ...format,
            files: [{ ...format.files[0]!, file: `${index === 0 ? "sm" : "md"}.${format.format}` }],
          })),
        },
      }),
      imageManifest({
        image: {
          formats: imageManifest().image!.formats.map((format) => ({
            ...format,
            files: [
              { ...format.files[0]!, file: `sm.${format.format}` },
              { ...format.files[0]!, file: `sm.${format.format}`, width: 1280 },
            ],
          })),
        },
      }),
      videoManifest({
        poster: {
          formats: videoManifest().poster!.formats.map((format) => ({
            ...format,
            files: [{ ...format.files[0]!, file: "not-poster." + format.format }],
          })),
        },
      }),
      { ...videoManifest(), audio: audioManifest().audio },
      audioManifest({
        audio: audioManifest().audio!.map((entry) =>
          entry.variant === "aac" ? { ...entry, status: "ready" as const, durationMs: null, size: 10 } : entry,
        ),
      }),
      audioManifest({ audio: [audioManifest().audio![1]!, audioManifest().audio![0]!] }),
      documentManifest({ assetId: "0".repeat(63) }),
      { ...documentManifest(), image: imageManifest().image },
      documentManifest({ size: -1 }),
    ];
    for (const candidate of cases) {
      expect(isMediaManifest(candidate), JSON.stringify(candidate)).toBe(false);
    }
    expect(isMediaManifest(imageManifest())).toBe(true);
    expect(isMediaManifest(videoManifest())).toBe(true);
    expect(
      isMediaManifest(
        videoManifest({
          video: videoManifest().video!.map((entry) => ({ ...entry, audioCodec: null })),
        }),
      ),
    ).toBe(true);
    expect(isMediaManifest(audioManifest())).toBe(true);
    expect(isMediaManifest(documentManifest())).toBe(true);
  });

  it("rejects manifest responses with invalid video/audio ordering or files", async () => {
    fetchMock.mockResolvedValue(jsonResponse(videoManifest({ video: [] })));
    await expect(getMediaManifest(HASH)).rejects.toThrow("invalid media service response");
    fetchMock.mockResolvedValue(
      jsonResponse(audioManifest({ audio: audioManifest().audio!.slice(0, 1) })),
    );
    await expect(getMediaManifest(HASH)).rejects.toThrow("invalid media service response");
  });

  it("omits the JSON content-type on body-less requests", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, purged: false }));
    await expect(deleteMedia("abc")).resolves.toEqual({ success: true, purged: false });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/media/abc");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
  });

  it("parses the full media stats envelope with derivative counts", async () => {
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

  it("rejects stats without derivative status counts", async () => {
    const missingDerivatives = {
      ...stats,
      storage: { bytes: 100, media: 2, assets: 3, variants: 4 },
    };
    fetchMock.mockResolvedValue(jsonResponse(missingDerivatives));
    await expect(getMediaStats()).rejects.toThrow("invalid media service response");

    const missingCount = {
      ...stats,
      storage: { ...stats.storage, derivatives: { ...stats.storage.derivatives, failed: undefined } },
    };
    fetchMock.mockResolvedValue(jsonResponse(missingCount));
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
      .mockResolvedValueOnce(jsonResponse(stats))
      .mockResolvedValueOnce(jsonResponse(imageManifest()));
    await getMediaSettings();
    await getMediaStats();
    await getMediaManifest(HASH);
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([3_000, 3_000, 3_000]);
    timeout.mockRestore();
  });

  it("applies a 10-second default to ordinary mutations", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    await putMediaReference("web-starter-app", "home_background", HASH, {});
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

  it("extracts stable media-service error codes from JSON or message prefixes", () => {
    expect(mediaServiceErrorCode(new MediaServiceError(422, '{"error":"video_decode_failed"}'))).toBe(
      "video_decode_failed",
    );
    expect(
      mediaServiceErrorCode(new MediaServiceError(415, '{"error":"unsupported_media_type: image/gif"}')),
    ).toBe("unsupported_media_type");
    expect(mediaServiceErrorCode(new MediaServiceError(503, "unavailable"))).toBeNull();
    expect(mediaServiceErrorCode(new MediaServiceError(422, '{"error":5}'))).toBeNull();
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

  it("omits x-allowed-kinds when allowedKinds is empty or absent", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(metadata()))
      .mockResolvedValueOnce(jsonResponse(metadata()));
    await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
    });
    await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
      allowedKinds: [],
    });

    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      const headers = init.headers as Record<string, string>;
      expect(headers["x-allowed-kinds"]).toBeUndefined();
    }
  });

  it("sends x-allowed-kinds when allowedKinds is non-empty", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata()));
    await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
      allowedKinds: ["image", "video"],
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["x-allowed-kinds"]).toBe("image,video");
  });

  it("reads a reference with encoded path segments", async () => {
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    const result = await getMediaReference("my app", "home/background");
    expect(result.ref.assetId).toBe(HASH);
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("http://media.test:8081/media/api/v1/refs/my%20app/home%2Fbackground");
  });

  it("writes a reference with an opaque payload", async () => {
    fetchMock.mockResolvedValue(jsonResponse(referenceResponse()));
    await putMediaReference("web-starter-app", "home_background", HASH, {
      alt: "Logo",
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "http://media.test:8081/media/api/v1/refs/web-starter-app/home_background",
    );
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({
      assetId: HASH,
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

  it("parses asset ids and lifecycle fields on upload", async () => {
    fetchMock.mockResolvedValue(jsonResponse(metadata({ referenced: false, referencedAt: null })));
    const media = await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
    });
    expect(media.id).toBe(HASH);
    expect(media.blobId).toBe(BLOB);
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
    await expect(listMediaReferences("ns")).rejects.toThrow("MEDIA_API_TOKEN");
  });

  it("serializes reference tag/search/visibility/repeated kind filters", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ items: [referenceResponse()], total: 1, limit: 5, offset: 2 }),
    );
    await listMediaReferences("web-starter-app", "library:", {
      q: "äö & name",
      tag: HASH,
      visibility: "public",
      kinds: ["image", "video"],
      limit: 5,
      offset: 2,
    });
    const [url] = fetchMock.mock.calls[0] as [string];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/media/api/v1/refs");
    expect(parsed.searchParams.get("namespace")).toBe("web-starter-app");
    expect(parsed.searchParams.get("prefix")).toBe("library:");
    expect(parsed.searchParams.get("q")).toBe("äö & name");
    expect(parsed.searchParams.get("tag")).toBe(HASH);
    expect(parsed.searchParams.get("visibility")).toBe("public");
    expect(parsed.searchParams.getAll("kind")).toEqual(["image", "video"]);
    expect(parsed.searchParams.get("limit")).toBe("5");
    expect(parsed.searchParams.get("offset")).toBe("2");
  });

  it("rejects reference responses missing tags or with malformed tag entries", async () => {
    const malformed = [
      referenceResponse({ tags: undefined }),
      referenceResponse({ tags: null }),
      referenceResponse({ tags: "Hero" }),
      referenceResponse({ tags: [{ id: "bad", name: "Hero" }] }),
      referenceResponse({ tags: [{ id: HASH }] }),
      referenceResponse({ tags: [{ id: HASH, name: 5 }] }),
    ];
    for (const candidate of malformed) {
      fetchMock.mockResolvedValueOnce(jsonResponse(candidate));
      await expect(getMediaReference("app", "key")).rejects.toThrow(
        "invalid media service response",
      );
    }
    fetchMock.mockResolvedValueOnce(
      jsonResponse(referenceResponse({ tags: [{ id: HASH, name: "Hero" }] })),
    );
    const result = await getMediaReference("app", "key");
    expect(result.ref.tags).toEqual([{ id: HASH, name: "Hero" }]);
  });

  it("writes explicit empty tags on reference PUT and replaces tags through the tags route", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(referenceResponse()))
      .mockResolvedValueOnce(
        jsonResponse(referenceResponse({ tags: [{ id: HASH, name: "Hero" }] })),
      );
    await putMediaReference("web-starter-app", "home_background", HASH, {}, []);
    await replaceMediaReferenceTags("web-starter-app", "library:key", [HASH]);
    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(firstUrl).toBe(
      "http://media.test:8081/media/api/v1/refs/web-starter-app/home_background",
    );
    expect(JSON.parse(firstInit.body as string)).toEqual({
      assetId: HASH,
      payload: {},
      tags: [],
    });
    const [secondUrl, secondInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(secondUrl).toBe(
      "http://media.test:8081/media/api/v1/refs/web-starter-app/library%3Akey/tags",
    );
    expect(secondInit.method).toBe("PUT");
    expect(JSON.parse(secondInit.body as string)).toEqual({ tagIds: [HASH] });
  });

  it("lists, reads, creates, renames, and deletes tags with runtime guards", async () => {
    const tag = {
      id: HASH,
      namespace: "web-starter-app",
      name: "Hero",
      referenceCount: 2,
      createdAt: "2026-12-27T00:00:00Z",
      updatedAt: "2026-12-27T00:00:00Z",
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ items: [tag], total: 1, limit: 20, offset: 0 }))
      .mockResolvedValueOnce(jsonResponse(tag))
      .mockResolvedValueOnce(jsonResponse({ ...tag, referenceCount: 0 }, 201))
      .mockResolvedValueOnce(jsonResponse({ ...tag, name: "Hero 2" }))
      .mockResolvedValueOnce(jsonResponse({ success: true }));

    await expect(
      listMediaTags("web-starter-app", { q: "he", limit: 20, offset: 0 }),
    ).resolves.toEqual({ items: [tag], total: 1, limit: 20, offset: 0 });
    await expect(getMediaTag(HASH)).resolves.toEqual(tag);
    await expect(createMediaTag("web-starter-app", "Hero")).resolves.toMatchObject({
      referenceCount: 0,
    });
    await expect(renameMediaTag(HASH, "Hero 2")).resolves.toMatchObject({ name: "Hero 2" });
    await expect(deleteMediaTag(HASH)).resolves.toEqual({ success: true });

    const [listUrl] = fetchMock.mock.calls[0] as [string];
    expect(listUrl).toBe(
      "http://media.test:8081/media/api/v1/tags?namespace=web-starter-app&q=he&limit=20&offset=0",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `http://media.test:8081/media/api/v1/tags/${HASH}`,
    );
    const [postUrl, postInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(postUrl).toBe("http://media.test:8081/media/api/v1/tags");
    expect(postInit.method).toBe("POST");
    expect(JSON.parse(postInit.body as string)).toEqual({
      namespace: "web-starter-app",
      name: "Hero",
    });
    const [, patchInit] = fetchMock.mock.calls[3] as [string, RequestInit];
    expect(patchInit.method).toBe("PATCH");
    expect(JSON.parse(patchInit.body as string)).toEqual({ name: "Hero 2" });
    const [, deleteInit] = fetchMock.mock.calls[4] as [string, RequestInit];
    expect(deleteInit.method).toBe("DELETE");
  });

  it("rejects malformed tag and tag-list responses", async () => {
    const tag = {
      id: HASH,
      namespace: "web-starter-app",
      name: "Hero",
      referenceCount: 0,
      createdAt: "",
      updatedAt: "",
    };
    expect(isMediaTag(tag)).toBe(true);
    for (const candidate of [
      { ...tag, id: "bad" },
      { ...tag, namespace: 1 },
      { ...tag, name: null },
      { ...tag, referenceCount: -1 },
      { ...tag, referenceCount: 1.5 },
      { ...tag, createdAt: 1 },
    ]) {
      expect(isMediaTag(candidate)).toBe(false);
    }
    for (const body of [
      { items: null, total: 0, limit: 20, offset: 0 },
      { items: [{ ...tag, referenceCount: "0" }], total: 0, limit: 20, offset: 0 },
      { items: [], total: 0, limit: 20 },
    ]) {
      fetchMock.mockResolvedValueOnce(jsonResponse(body));
      await expect(listMediaTags("web-starter-app")).rejects.toThrow(
        "invalid media service response",
      );
    }
    fetchMock.mockResolvedValueOnce(jsonResponse({ ...tag, referenceCount: -1 }));
    await expect(getMediaTag(HASH)).rejects.toThrow("invalid media service response");
  });
});
