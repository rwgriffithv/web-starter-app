import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BackgroundUploadError,
  fetchAdminMediaLibrary,
  fetchAdminMediaPage,
  uploadBackgroundFile,
} from "./api";
import { formatUploadTimeout } from "./uploadErrors";

const ASSET_ID = "a".repeat(64);

class FakeXMLHttpRequest {
  static instances: FakeXMLHttpRequest[] = [];
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  timeout = 0;
  status = 0;
  responseText = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  sentBody: unknown = null;
  aborted = false;

  constructor() {
    FakeXMLHttpRequest.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.sentBody = body;
  }

  abort(): void {
    this.aborted = true;
  }

  static reset(): void {
    FakeXMLHttpRequest.instances = [];
  }
}

function mockEnvelope(data: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    return new Response(JSON.stringify({ success: true, data }), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  FakeXMLHttpRequest.reset();
  vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("admin media page uploadTimeoutMs parsing", () => {
  it("accepts a required positive integer uploadTimeoutMs", async () => {
    mockEnvelope({ uploadTimeoutMs: 123_456, homePicker: null, adminPicker: null });
    const page = await fetchAdminMediaPage();
    expect(page.uploadTimeoutMs).toBe(123_456);
  });

  it.each([
    {},
    { uploadTimeoutMs: 0 },
    { uploadTimeoutMs: -1 },
    { uploadTimeoutMs: 1.5 },
    { uploadTimeoutMs: "600000" },
    { uploadTimeoutMs: null },
  ])("rejects invalid uploadTimeoutMs payload %j", async (payload) => {
    mockEnvelope(payload);
    await expect(fetchAdminMediaPage()).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });
});

describe("admin media library page uploadTimeoutMs parsing", () => {
  it("accepts a required positive integer uploadTimeoutMs", async () => {
    mockEnvelope({ uploadTimeoutMs: 600_000 });
    const library = await fetchAdminMediaLibrary({ visibility: "private" });
    expect(library.uploadTimeoutMs).toBe(600_000);
  });

  it.each([
    {},
    { uploadTimeoutMs: 0 },
    { uploadTimeoutMs: -1 },
    { uploadTimeoutMs: 1.5 },
    { uploadTimeoutMs: "600000" },
    { uploadTimeoutMs: null },
  ])("rejects invalid uploadTimeoutMs payload %j", async (payload) => {
    mockEnvelope(payload);
    await expect(fetchAdminMediaLibrary({ visibility: "private" })).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });
});

describe("uploadBackgroundFile", () => {
  it("uses the server-provided timeout value on the XHR", async () => {
    const file = new File(["image"], "background.png", { type: "image/png" });
    const promise = uploadBackgroundFile({ target: "home", file, timeoutMs: 90_000 });
    expect(FakeXMLHttpRequest.instances).toHaveLength(1);
    const xhr = FakeXMLHttpRequest.instances[0]!;
    expect(xhr.timeout).toBe(90_000);
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toContain("target=home");
    expect(xhr.headers["content-type"]).toBe("image/png");

    xhr.status = 200;
    xhr.responseText = JSON.stringify({ assetId: ASSET_ID });
    xhr.onload?.();
    await expect(promise).resolves.toEqual({ assetId: ASSET_ID });
  });

  it("reports timeout errors with the server-enforced limit", async () => {
    const file = new File(["image"], "background.png", { type: "image/png" });
    const promise = uploadBackgroundFile({ target: "admin", file, timeoutMs: 600_000 });
    const xhr = FakeXMLHttpRequest.instances[0]!;
    expect(xhr.timeout).toBe(600_000);

    const caught = promise.catch((error: unknown) => error);
    xhr.ontimeout?.();
    const error = await caught;
    expect(error).toBeInstanceOf(BackgroundUploadError);
    if (!(error instanceof BackgroundUploadError)) throw error;
    expect(error.kind).toBe("timeout");
    expect(error.message).toContain("server-enforced limit of 10 minutes");
    expect(error.message).toContain("Larger transfers are unsupported.");
  });
});

describe("formatUploadTimeout", () => {
  it("formats configured limits for UI copy", () => {
    expect(formatUploadTimeout(600_000)).toBe("10 minutes");
    expect(formatUploadTimeout(60_000)).toBe("1 minute");
    expect(formatUploadTimeout(90_000)).toBe("90 seconds");
    expect(formatUploadTimeout(1500)).toBe("1500 ms");
  });
});
