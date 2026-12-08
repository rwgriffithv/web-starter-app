import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createUploadGrant,
  deleteMedia,
  getMediaSettings,
  listMedia,
  publicMediaUrl,
  signMediaUrl,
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
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("media-client", () => {
  it("builds public media URLs", () => {
    expect(publicMediaUrl("abc", "thumb.avif")).toBe("/media/public/abc/thumb.avif");
  });

  it("creates upload grants with the service token", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ token: "grant", maxBytes: 100, exp: 1, uploadUrl: "/media/uploads" }),
    );
    const grant = await createUploadGrant(100, 300);
    expect(grant.token).toBe("grant");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/upload-grants");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-token");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("omits the JSON content-type on body-less requests", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true, purged: false }));
    await deleteMedia("abc");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://media.test:8081/media/api/v1/media/abc");
    expect(init.method).toBe("DELETE");
    expect((init.headers as Record<string, string>)["content-type"]).toBeUndefined();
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

  it("parses asset ids alongside blob ids on upload", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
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
        deletedAt: null,
      }),
    );
    const media = await uploadMedia(new ReadableStream(), {
      filename: "x.png",
      contentType: "image/png",
      visibility: "public",
    });
    expect(media.id).toBe("a".repeat(64));
    expect(media.blobId).toBe("b".repeat(64));
  });

  it("encodes the filename as base64url for the media service", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        id: "a".repeat(64),
        blobId: "b".repeat(64),
        originalName: "测试.png",
        mime: "image/png",
        ext: "png",
        size: 3,
        width: 1,
        height: 1,
        kind: "image",
        visibility: "public",
        createdAt: "",
        deletedAt: null,
      }),
    );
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
    fetchMock.mockResolvedValue(
      jsonResponse({
        id: "a".repeat(64),
        originalName: "x.png",
        mime: "image/png",
        ext: "png",
        size: 3,
        width: 1,
        height: 1,
        kind: "image",
        visibility: "public",
        createdAt: "",
        deletedAt: null,
      }),
    );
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
    await expect(signMediaUrl("abc", "original.png")).rejects.toThrow("401");
  });

  it("requires a token", async () => {
    delete process.env.MEDIA_API_TOKEN;
    await expect(listMedia()).rejects.toThrow("MEDIA_API_TOKEN");
  });
});
