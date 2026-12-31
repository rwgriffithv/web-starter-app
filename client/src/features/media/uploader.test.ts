import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaUploadError, uploadCapabilityFile } from "./api";
import type { MediaUploadStatus, UploadCapability } from "./types";

const CAPABILITY_TOKEN = "capability-jwt";
const UPLOAD_ID = "1".repeat(32);
const ASSET_ID = "a".repeat(64);
const EXPIRES_AT = "2026-12-31T12:00:00.000Z";

const CAPABILITY: UploadCapability = {
  token: CAPABILITY_TOKEN,
  maxBytes: 1024 * 1024,
  exp: 0,
  uploadUrl: "/media/uploads",
};

type XhrHandler = (xhr: FakeXMLHttpRequest) => void;

class FakeXMLHttpRequest {
  static requests: FakeXMLHttpRequest[] = [];
  static handler: XhrHandler | null = null;

  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  status = 0;
  responseText = "";
  responseHeaders: Record<string, string> = {};
  method = "";
  url = "";
  headers: Record<string, string> = {};
  sentBody: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;

  constructor() {
    FakeXMLHttpRequest.requests.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name.toLowerCase()] = value;
  }

  getResponseHeader(name: string): string | null {
    return this.responseHeaders[name.toLowerCase()] ?? null;
  }

  send(body: unknown): void {
    this.sentBody = body;
    FakeXMLHttpRequest.handler?.(this);
  }

  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }

  respond(status: number, body?: unknown, headers: Record<string, string> = {}): void {
    this.status = status;
    this.responseText =
      body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    this.responseHeaders = Object.fromEntries(
      Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
    );
    this.onload?.();
  }

  networkError(): void {
    this.onerror?.();
  }

  uploadProgress(loaded: number, total: number): void {
    this.upload.onprogress?.({
      lengthComputable: true,
      loaded,
      total,
    } as ProgressEvent);
  }

  static reset(handler: XhrHandler): void {
    FakeXMLHttpRequest.requests = [];
    FakeXMLHttpRequest.handler = handler;
  }
}

function uploadBody(request: FakeXMLHttpRequest): string {
  const body = request.sentBody;
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body)).toString("utf8");
  if (typeof body === "string") return body;
  throw new Error("unexpected request body type");
}

function sha256(request: FakeXMLHttpRequest): string {
  const body = request.sentBody;
  if (!(body instanceof ArrayBuffer)) throw new Error("expected binary chunk body");
  return createHash("sha256").update(new Uint8Array(body)).digest("hex");
}

function uploadStatus(overrides: Partial<MediaUploadStatus> = {}): MediaUploadStatus {
  return {
    uploadId: UPLOAD_ID,
    state: "active",
    offset: 0,
    length: 6,
    chunkSize: 4,
    expiresAt: EXPIRES_AT,
    ...overrides,
  };
}

function fileOf(content: string, name = "clip.png", type = "image/png"): File {
  return new File([content], name, { type });
}

function chunkOffset(request: FakeXMLHttpRequest): number {
  const segment = request.url.split("/").at(-1);
  if (segment === undefined) throw new Error("missing chunk offset");
  return Number(segment);
}

function assertCreateRequest(xhr: FakeXMLHttpRequest): void {
  expect(xhr.headers.authorization).toBe(`Upload ${CAPABILITY_TOKEN}`);
  expect(xhr.headers["idempotency-key"]).toBeUndefined();
  expect(JSON.parse(String(xhr.sentBody))).toEqual({
    length: 6,
    filename: "clip.png",
    visibility: "private",
    kind: "image",
  });
}

function assertChunkRequest(xhr: FakeXMLHttpRequest, hash: string): void {
  expect(xhr.headers.authorization).toBe(`Upload ${CAPABILITY_TOKEN}`);
  expect(xhr.headers["content-type"]).toBe("application/octet-stream");
  expect(xhr.headers["upload-chunk-sha256"]).toBe(hash);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
}

function assertDeleteAuthorization(xhr: FakeXMLHttpRequest): void {
  expect(xhr.headers.authorization).toBe(`Upload ${CAPABILITY_TOKEN}`);
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("uploadCapabilityFile", () => {
  it("creates, chunks with SHA-256, completes, polls finishing, and returns the asset", async () => {
    const progress: number[] = [];
    const chunks: { offset: number; text: string; hash: string }[] = [];
    let createCount = 0;
    let completeCount = 0;
    let statusCount = 0;
    let deleteCount = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        createCount += 1;
        assertCreateRequest(xhr);
        xhr.respond(201, uploadStatus());
      } else if (xhr.method === "PUT" && xhr.url.includes("/chunks/")) {
        const offset = chunkOffset(xhr);
        const hash = sha256(xhr);
        assertChunkRequest(xhr, hash);
        const text = uploadBody(xhr);
        chunks.push({ offset, text, hash });
        if (offset === 0) {
          xhr.uploadProgress(2, 4);
          xhr.respond(200, uploadStatus({ offset: 4 }));
        } else {
          xhr.uploadProgress(1, 2);
          xhr.respond(200, uploadStatus({ offset: 6 }));
        }
      } else if (xhr.method === "POST" && xhr.url === `/media/uploads/${UPLOAD_ID}/complete`) {
        completeCount += 1;
        xhr.respond(202, uploadStatus({ state: "finishing", offset: 6 }), {
          "Retry-After": "0",
        });
      } else if (xhr.method === "GET" && xhr.url === `/media/uploads/${UPLOAD_ID}`) {
        statusCount += 1;
        xhr.respond(200, uploadStatus({ state: "completed", offset: 6, assetId: ASSET_ID }));
      } else if (xhr.method === "DELETE") {
        deleteCount += 1;
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const result = await uploadCapabilityFile({
      file: fileOf("abcdef"),
      capability: CAPABILITY,
      visibility: "private",
      kind: "image",
      timeoutMs: 60_000,
      onProgress: (percent) => progress.push(percent),
    });

    expect(result).toEqual({ uploadId: UPLOAD_ID, assetId: ASSET_ID });
    expect(createCount).toBe(1);
    expect(completeCount).toBe(1);
    expect(statusCount).toBe(1);
    expect(deleteCount).toBe(0);
    expect(chunks.map((chunk) => [chunk.offset, chunk.text])).toEqual([
      [0, "abcd"],
      [4, "ef"],
    ]);
    expect(chunks[0]!.hash).toBe(createHash("sha256").update("abcd").digest("hex"));
    expect(chunks[1]!.hash).toBe(createHash("sha256").update("ef").digest("hex"));
    expect(progress.at(0)).toBe(0);
    expect(progress.at(-1)).toBe(100);
    expect(progress.every((value) => value >= 0 && value <= 100)).toBe(true);
  });

  it("resumes from GET status after a lost chunk response without resending the committed chunk", async () => {
    const offsets: number[] = [];
    let committed = 0;
    let statusGets = 0;
    let lostOnce = false;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 8 }));
      } else if (xhr.method === "PUT" && xhr.url.includes("/chunks/")) {
        const offset = chunkOffset(xhr);
        offsets.push(offset);
        if (!lostOnce) {
          lostOnce = true;
          committed = 4;
          xhr.networkError();
          return;
        }
        committed = 8;
        xhr.respond(200, uploadStatus({ offset: committed, length: 8 }));
      } else if (xhr.method === "GET" && xhr.url === `/media/uploads/${UPLOAD_ID}`) {
        statusGets += 1;
        xhr.respond(200, uploadStatus({ offset: committed, length: 8 }));
      } else if (xhr.method === "POST" && xhr.url.endsWith("/complete")) {
        xhr.respond(
          200,
          uploadStatus({ state: "completed", offset: 8, length: 8, assetId: ASSET_ID }),
        );
      } else if (xhr.method === "DELETE") {
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const result = await uploadCapabilityFile({
      file: fileOf("abcdefgh"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
    });

    expect(result.assetId).toBe(ASSET_ID);
    expect(statusGets).toBe(1);
    expect(offsets).toEqual([0, 4]);
    expect(FakeXMLHttpRequest.requests.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("retries a chunk after an unchanged GET status", async () => {
    const offsets: number[] = [];
    let retried = false;
    let statusGets = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT" && xhr.url.includes("/chunks/")) {
        offsets.push(chunkOffset(xhr));
        if (!retried) {
          retried = true;
          xhr.respond(429, { error: "rate_limited" }, { "Retry-After": "0" });
          return;
        }
        xhr.respond(200, uploadStatus({ offset: 4, length: 4 }));
      } else if (xhr.method === "GET" && xhr.url === `/media/uploads/${UPLOAD_ID}`) {
        statusGets += 1;
        xhr.respond(200, uploadStatus({ offset: 0, length: 4 }));
      } else if (xhr.method === "POST" && xhr.url.endsWith("/complete")) {
        xhr.respond(
          200,
          uploadStatus({ state: "completed", offset: 4, length: 4, assetId: ASSET_ID }),
        );
      } else if (xhr.method === "DELETE") {
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const result = await uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
    });

    expect(result).toEqual({ uploadId: UPLOAD_ID, assetId: ASSET_ID });
    expect(statusGets).toBe(1);
    expect(offsets).toEqual([0, 0]);
    expect(FakeXMLHttpRequest.requests.some((request) => request.method === "DELETE")).toBe(false);
  });

  it("maps hash mismatches without retry and cleans up the active session", async () => {
    let deleteCount = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT") {
        xhr.respond(422, { error: "chunk_hash_mismatch" });
      } else if (xhr.method === "DELETE") {
        deleteCount += 1;
        assertDeleteAuthorization(xhr);
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const caughtPromise = uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
    }).catch((caught: unknown) => caught);
    const error = await caughtPromise;

    expect(error).toBeInstanceOf(MediaUploadError);
    if (!(error instanceof MediaUploadError)) throw error;
    expect(error.status).toBe(422);
    expect(error.code).toBe("chunk_hash_mismatch");
    expect(error.kind).toBe("http");
    expect(deleteCount).toBe(1);
    expect(FakeXMLHttpRequest.requests.filter((request) => request.method === "PUT")).toHaveLength(
      1,
    );
  });

  it("cleans up the active session when the caller aborts", async () => {
    const controller = new AbortController();
    let putRequest: FakeXMLHttpRequest | null = null;
    let deleteCount = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT") {
        putRequest = xhr;
      } else if (xhr.method === "DELETE") {
        deleteCount += 1;
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const caughtPromise = uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
      signal: controller.signal,
    }).catch((caught: unknown) => caught);
    await vi.waitFor(() => expect(putRequest).not.toBeNull());
    controller.abort();
    await expect(caughtPromise).resolves.toMatchObject({
      code: "upload_aborted",
      kind: "aborted",
      aborted: true,
    });
    expect(deleteCount).toBe(1);
    expect(putRequest!.aborted).toBe(true);
  });

  it("aborts with a timeout, cleans up an active session, and reports the timeout", async () => {
    let putRequest: FakeXMLHttpRequest | null = null;
    let deleteCount = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT") {
        putRequest = xhr;
      } else if (xhr.method === "DELETE") {
        deleteCount += 1;
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const caughtPromise = uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 50,
    }).catch((caught: unknown) => caught);
    await vi.waitFor(() => expect(putRequest).not.toBeNull());
    const error = await caughtPromise;
    expect(error).toMatchObject({
      code: "timeout",
      kind: "timeout",
      timedOut: true,
    });
    expect(putRequest!.aborted).toBe(true);
    expect(deleteCount).toBe(1);
  });

  it("polls finishing with Retry-After delays and bounded backoff", async () => {
    vi.useFakeTimers();
    let statusGets = 0;
    let completeSeenResolve: (() => void) | null = null;
    const completeSeen = new Promise<void>((resolve) => {
      completeSeenResolve = resolve;
    });
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT") {
        xhr.respond(200, uploadStatus({ offset: 4, length: 4 }));
      } else if (xhr.method === "POST" && xhr.url.endsWith("/complete")) {
        xhr.respond(202, uploadStatus({ state: "finishing", offset: 4, length: 4 }), {
          "Retry-After": "2",
        });
        completeSeenResolve?.();
      } else if (xhr.method === "GET" && xhr.url === `/media/uploads/${UPLOAD_ID}`) {
        statusGets += 1;
        if (statusGets === 1) {
          xhr.respond(200, uploadStatus({ state: "finishing", offset: 4, length: 4 }), {
            "Retry-After": "1",
          });
          return;
        }
        xhr.respond(
          200,
          uploadStatus({ state: "completed", offset: 4, length: 4, assetId: ASSET_ID }),
        );
      } else if (xhr.method === "DELETE") {
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const promise = uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
    });
    await completeSeen;
    await vi.advanceTimersByTimeAsync(0);
    expect(statusGets).toBe(0);
    await vi.advanceTimersByTimeAsync(1999);
    expect(statusGets).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(statusGets).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(statusGets).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(statusGets).toBe(2);
    await expect(promise).resolves.toEqual({ uploadId: UPLOAD_ID, assetId: ASSET_ID });
  });

  it("maps terminal poll failures without deleting a finishing or terminal session", async () => {
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, uploadStatus({ length: 4 }));
      } else if (xhr.method === "PUT") {
        xhr.respond(200, uploadStatus({ offset: 4, length: 4 }));
      } else if (xhr.method === "POST" && xhr.url.endsWith("/complete")) {
        xhr.respond(202, uploadStatus({ state: "finishing", offset: 4, length: 4 }), {
          "Retry-After": "0",
        });
      } else if (xhr.method === "GET" && xhr.url === `/media/uploads/${UPLOAD_ID}`) {
        xhr.respond(
          200,
          uploadStatus({
            state: "failed",
            offset: 4,
            length: 4,
            error: "video_decode_failed",
          }),
        );
      } else if (xhr.method === "DELETE") {
        throw new Error("terminal upload must not be deleted");
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    const caughtPromise = uploadCapabilityFile({
      file: fileOf("abcd"),
      capability: CAPABILITY,
      visibility: "private",
      timeoutMs: 60_000,
    }).catch((caught: unknown) => caught);
    const error = await caughtPromise;

    expect(error).toBeInstanceOf(MediaUploadError);
    if (!(error instanceof MediaUploadError)) throw error;
    expect(error.code).toBe("video_decode_failed");
    expect(error.status).toBe(422);
    expect(error.state).toBe("failed");
  });

  it("rejects invalid status responses before a session can be used", async () => {
    let deleteCount = 0;
    FakeXMLHttpRequest.reset((xhr) => {
      if (xhr.method === "POST" && xhr.url === "/media/uploads") {
        xhr.respond(201, { ...uploadStatus({ length: 4 }), offset: 5 });
      } else if (xhr.method === "DELETE") {
        deleteCount += 1;
        xhr.respond(204);
      } else {
        throw new Error(`unexpected request ${xhr.method} ${xhr.url}`);
      }
    });

    await expect(
      uploadCapabilityFile({
        file: fileOf("abcd"),
        capability: CAPABILITY,
        visibility: "private",
        timeoutMs: 60_000,
      }),
    ).rejects.toMatchObject({ code: "invalid_response", kind: "invalid_response" });
    expect(deleteCount).toBe(0);
  });
});
