import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BackgroundUploadError,
  browseMediaPicker,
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

function adminMediaPagePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    homeBackground: null,
    adminBackground: null,
    adminDelivery: null,
    homeView: null,
    homePicker: { data: null, unavailable: true },
    adminPicker: { data: null, unavailable: true },
    pickerTags: { data: null, unavailable: true },
    mediaSettings: null,
    uploadMaxParallel: 3,
    uploadTimeoutMs: 90_000,
    ...overrides,
  };
}

function adminMediaLibraryPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    visibility: "private",
    q: "",
    tag: "",
    page: 1,
    maxParallel: 3,
    uploadTimeoutMs: 90_000,
    total: 0,
    limit: 24,
    offset: 0,
    from: 0,
    to: 0,
    hasPrevious: false,
    hasNext: false,
    pastEnd: false,
    tagFilterUnavailable: false,
    tagsUnavailable: false,
    listError: null,
    cards: [],
    items: [],
    libraryPage: null,
    manifests: {},
    urlScope: null,
    activeTag: null,
    tagPage: null,
    ...overrides,
  };
}

describe("admin media page uploadTimeoutMs parsing", () => {
  it("accepts a required positive integer uploadTimeoutMs", async () => {
    mockEnvelope(adminMediaPagePayload({ uploadTimeoutMs: 123_456 }));
    const page = await fetchAdminMediaPage();
    expect(page.uploadTimeoutMs).toBe(123_456);
  });

  it("rejects missing uploadTimeoutMs", async () => {
    const payload = adminMediaPagePayload();
    delete payload.uploadTimeoutMs;
    mockEnvelope(payload);
    await expect(fetchAdminMediaPage()).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it.each([0, -1, 1.5, "600000", null])(
    "rejects invalid uploadTimeoutMs value %j",
    async (value) => {
      mockEnvelope(adminMediaPagePayload({ uploadTimeoutMs: value }));
      await expect(fetchAdminMediaPage()).rejects.toMatchObject({
        status: 200,
        code: "invalid_response",
      });
    },
  );
});

describe("admin media library page uploadTimeoutMs parsing", () => {
  it("accepts a required positive integer uploadTimeoutMs", async () => {
    mockEnvelope(adminMediaLibraryPayload({ uploadTimeoutMs: 600_000 }));
    const library = await fetchAdminMediaLibrary({ visibility: "private" });
    expect(library.uploadTimeoutMs).toBe(600_000);
  });

  it("rejects missing uploadTimeoutMs", async () => {
    const payload = adminMediaLibraryPayload();
    delete payload.uploadTimeoutMs;
    mockEnvelope(payload);
    await expect(fetchAdminMediaLibrary({ visibility: "private" })).rejects.toMatchObject({
      status: 200,
      code: "invalid_response",
    });
  });

  it.each([0, -1, 1.5, "600000", null])(
    "rejects invalid uploadTimeoutMs value %j",
    async (value) => {
      mockEnvelope(adminMediaLibraryPayload({ uploadTimeoutMs: value }));
      await expect(fetchAdminMediaLibrary({ visibility: "private" })).rejects.toMatchObject({
        status: 200,
        code: "invalid_response",
      });
    },
  );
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

describe("browseMediaPicker query contract", () => {
  it("sends admin visibility and omits visibility for home", async () => {
    const adminFetch = mockEnvelope({ items: [], total: 0, limit: 12, offset: 0 });
    await browseMediaPicker({
      target: "admin",
      visibility: "all",
      q: "hero",
      kinds: ["image", "video"],
    });
    const adminUrl = new URL(String(adminFetch.mock.calls[0]?.[0]), "http://app.test");
    expect(adminUrl.pathname).toBe("/api/admin/media/picker");
    expect(adminUrl.searchParams.get("target")).toBe("admin");
    expect(adminUrl.searchParams.get("visibility")).toBe("all");
    expect(adminUrl.searchParams.get("q")).toBe("hero");
    expect(adminUrl.searchParams.getAll("kinds")).toEqual(["image", "video"]);
    expect(adminUrl.searchParams.get("offset")).toBe("0");
    expect(adminUrl.searchParams.get("limit")).toBe("12");

    const homeFetch = mockEnvelope({ items: [], total: 0, limit: 12, offset: 0 });
    await browseMediaPicker({ target: "home", q: "hero" });
    const homeUrl = new URL(String(homeFetch.mock.calls[0]?.[0]), "http://app.test");
    expect(homeUrl.searchParams.get("target")).toBe("home");
    expect(homeUrl.searchParams.has("visibility")).toBe(false);
  });

  it("parses mixed-visibility picker items", async () => {
    const publicId = "1".repeat(64);
    const privateId = "2".repeat(64);
    mockEnvelope({
      items: [
        {
          key: `library:${publicId}`,
          assetId: publicId,
          originalName: "public.png",
          kind: "image",
          visibility: "public",
          tags: [],
        },
        {
          key: `library:${privateId}`,
          assetId: privateId,
          originalName: "private.mp4",
          kind: "video",
          visibility: "private",
          tags: [],
        },
      ],
      total: 2,
      limit: 12,
      offset: 0,
    });
    const result = await browseMediaPicker({ target: "admin", visibility: "all" });
    expect(result.items.map((item) => item.visibility)).toEqual(["public", "private"]);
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
