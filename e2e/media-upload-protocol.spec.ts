import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page, type Route } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";

// Browser protocol coverage for the first-party chunk uploader. The stack
// provides auth/admin routes; this spec intercepts the media upload protocol
// so create/chunk/status/complete/delete/resume/retry/abort/multi-tab flows
// are deterministic without allocating media storage.
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = mediaAdminCredentials();
const LIBRARY_IMAGE = path.resolve("test-assets/home-background.png");
const CHUNK_SIZE = 4096;
const ASSET_ID = "a".repeat(64);
const CAPABILITY = {
  token: "upload-cap-token",
  maxBytes: 1024 * 1024,
  exp: 9_999_999_999,
  uploadUrl: "/media/uploads",
};

interface UploadState {
  uploadId: string;
  length: number;
  chunkSize: number;
  offset: number;
  assetId: string;
  completed: boolean;
  finishingPolls: number;
  completeCalled: boolean;
}

interface ProtocolHarness {
  requests: Array<{
    method: string;
    path: string;
    authorization: string | undefined;
    chunkHash: string | undefined;
  }>;
  capabilityBodies: string[];
  deletes: string[];
}

function adminLibraryPayload(visibility: "private" | "public"): unknown {
  return {
    visibility,
    q: "",
    tag: "",
    page: 1,
    maxParallel: 3,
    uploadTimeoutMs: 90_000,
    total: 0,
    from: 0,
    to: 0,
    hasPrevious: false,
    hasNext: false,
    pastEnd: false,
    tagFilterUnavailable: false,
    tagsUnavailable: false,
    listError: null,
    items: [],
    libraryPage: { items: [], total: 0, limit: 24, offset: 0 },
    manifests: {},
    cards: [],
    activeTag: null,
    tagPage: { items: [], total: 0, limit: 20, offset: 0 },
    urlScope:
      visibility === "private"
        ? { visibility: "private", capability: "library-scope-capability" }
        : { visibility: "public" },
  };
}

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

async function installLibraryAndFinalizeRoutes(
  page: Page,
  harness: ProtocolHarness,
): Promise<void> {
  await page.route("**/api/admin/media/library*", async (route) => {
    const url = new URL(route.request().url());
    const visibility = url.searchParams.get("visibility") === "public" ? "public" : "private";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, data: adminLibraryPayload(visibility) }),
    });
  });
  await page.route("**/api/admin/media/upload-capability", async (route) => {
    harness.capabilityBodies.push(route.request().postData() ?? "");
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(CAPABILITY),
    });
  });
  await page.route("**/api/admin/media/finalize", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, key: `library:${ASSET_ID}` }),
    });
  });
}

function recordRequest(route: Route, harness: ProtocolHarness): void {
  const request = route.request();
  const headers = request.headers();
  harness.requests.push({
    method: request.method(),
    path: new URL(request.url()).pathname,
    authorization: headers.authorization,
    chunkHash: headers["upload-chunk-sha256"],
  });
}

async function fulfillStatus(
  route: Route,
  upload: UploadState,
  overrides: Record<string, unknown> = {},
  status = 200,
  headers: Record<string, string> = {},
): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers,
    body: JSON.stringify({
      uploadId: upload.uploadId,
      state: "active",
      offset: upload.offset,
      length: upload.length,
      chunkSize: upload.chunkSize,
      expiresAt: "2027-01-01T00:00:00Z",
      ...overrides,
    }),
  });
}

async function installProtocolRoutes(
  page: Page,
  harness: ProtocolHarness,
  options: {
    uploads: Map<string, UploadState>;
    failFirstChunk?: boolean;
    holdFirstChunkMs?: number;
    hashMismatch?: boolean;
    finishDelayPolls?: number;
  },
): Promise<void> {
  const { uploads } = options;
  const firstChunkAttempts = new Map<string, number>();
  let nextUploadSeq = 0;
  await page.route("**/media/uploads**", async (route) => {
    recordRequest(route, harness);
    const request = route.request();
    const method = request.method();
    const pathname = new URL(request.url()).pathname;
    const base = "/media/uploads";

    if (method === "POST" && pathname === base) {
      let body: { filename?: string; length?: number; visibility?: string } = {};
      try {
        body = JSON.parse(request.postData() ?? "{}");
      } catch {
        body = {};
      }
      const filename = body.filename ?? "upload.png";
      nextUploadSeq += 1;
      const upload: UploadState = {
        uploadId: nextUploadSeq.toString(16).padStart(32, "0"),
        length: body.length ?? 0,
        chunkSize: CHUNK_SIZE,
        offset: 0,
        assetId: ASSET_ID,
        completed: false,
        finishingPolls: 0,
        completeCalled: false,
      };
      uploads.set(filename, upload);
      await fulfillStatus(route, upload);
      return;
    }

    const upload = [...uploads.values()].find((entry) => pathname.includes(entry.uploadId));
    if (!upload) {
      await route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ error: "upload_not_found" }),
      });
      return;
    }

    const chunkMatch = /^\/media\/uploads\/([a-f0-9]{32})\/chunks\/(\d+)$/.exec(pathname);
    if (method === "PUT" && chunkMatch) {
      const offset = Number(chunkMatch[2]);
      const attemptKey = `${upload.uploadId}:${offset}`;
      const attempts = (firstChunkAttempts.get(attemptKey) ?? 0) + 1;
      firstChunkAttempts.set(attemptKey, attempts);
      if (options.failFirstChunk && attempts === 1) {
        await route.abort("failed");
        return;
      }
      if (options.holdFirstChunkMs && attempts === 1) {
        await new Promise((resolve) => setTimeout(resolve, options.holdFirstChunkMs));
        await route
          .fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              uploadId: upload.uploadId,
              state: "active",
              offset: upload.offset,
              length: upload.length,
              chunkSize: upload.chunkSize,
              expiresAt: "2027-01-01T00:00:00Z",
            }),
          })
          .catch(() => undefined);
        return;
      }
      if (options.hashMismatch) {
        await route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({ error: "chunk_hash_mismatch" }),
        });
        return;
      }
      upload.offset = Math.min(upload.length, offset + upload.chunkSize);
      await fulfillStatus(route, upload);
      return;
    }

    if (method === "POST" && pathname === `${base}/${upload.uploadId}/complete`) {
      upload.offset = upload.length;
      upload.completeCalled = true;
      await fulfillStatus(route, upload, { state: "finishing" }, 202);
      return;
    }

    if (method === "GET" && pathname === `${base}/${upload.uploadId}`) {
      if (!upload.completeCalled) {
        await fulfillStatus(route, upload);
        return;
      }
      if (upload.finishingPolls < (options.finishDelayPolls ?? 0)) {
        upload.finishingPolls += 1;
        await fulfillStatus(route, upload, { state: "finishing" }, 200, { "Retry-After": "0" });
        return;
      }
      upload.completed = true;
      await fulfillStatus(route, upload, { state: "completed", assetId: upload.assetId });
      return;
    }

    if (method === "DELETE" && pathname === `${base}/${upload.uploadId}`) {
      harness.deletes.push(upload.uploadId);
      uploads.delete(
        [...uploads.entries()].find(([, entry]) => entry.uploadId === upload.uploadId)?.[0] ?? "",
      );
      await route.fulfill({ status: 204 });
      return;
    }

    await route.fulfill({
      status: 405,
      contentType: "application/json",
      body: JSON.stringify({ error: "method_not_allowed" }),
    });
  });
}

function harness(): ProtocolHarness {
  return { requests: [], capabilityBodies: [], deletes: [] };
}

test.describe.configure({ mode: "serial" });

test.describe("media upload protocol", () => {
  test("resumes after a lost chunk response, polls finishing, finalizes, and omits removed TTL", async ({
    page,
  }) => {
    await login(page);
    const state = harness();
    const uploads = new Map<string, UploadState>();
    await installLibraryAndFinalizeRoutes(page, state);
    await installProtocolRoutes(page, state, {
      uploads,
      failFirstChunk: true,
      finishDelayPolls: 1,
    });

    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");
    const fileBuffer = await fs.readFile(LIBRARY_IMAGE);
    const name = `protocol-success-${Date.now()}.png`;
    await page.locator(".media-library-upload input[type=file]").setInputFiles({
      name,
      mimeType: "image/png",
      buffer: fileBuffer,
    });
    await expect(page.locator(".library-uploader-row").filter({ hasText: name })).toHaveCount(0, {
      timeout: 30_000,
    });

    const capabilityBody = JSON.parse(state.capabilityBodies[0] ?? "{}");
    expect(capabilityBody).toMatchObject({ visibility: "private", maxBytes: fileBuffer.length });
    expect("ttl" in capabilityBody).toBe(false);

    const upload = uploads.get(name);
    expect(upload?.completeCalled).toBe(true);
    expect(upload?.offset).toBe(fileBuffer.length);
    expect(upload?.completed).toBe(true);
    expect(state.deletes).toEqual([]);

    const creates = state.requests.filter(
      (request) => request.method === "POST" && request.path === "/media/uploads",
    );
    expect(creates).toHaveLength(1);
    const chunkPuts = state.requests.filter(
      (request) => request.method === "PUT" && request.path.includes("/chunks/"),
    );
    expect(chunkPuts.length).toBeGreaterThanOrEqual(3);
    for (const put of chunkPuts) {
      expect(put.authorization).toBe(`Upload ${CAPABILITY.token}`);
      expect(put.chunkHash).toMatch(/^[a-f0-9]{64}$/);
    }
    expect(chunkPuts[0]?.path.endsWith("/chunks/0")).toBe(true);
    expect(
      state.requests.some(
        (request) =>
          request.method === "GET" && request.path === `/media/uploads/${upload?.uploadId}`,
      ),
    ).toBe(true);
    expect(
      state.requests.some(
        (request) =>
          request.method === "POST" &&
          request.path === `/media/uploads/${upload?.uploadId}/complete`,
      ),
    ).toBe(true);
  });

  test("cleans up an active session on an aborted chunk upload", async ({ page }) => {
    await login(page);
    const state = harness();
    const uploads = new Map<string, UploadState>();
    await installLibraryAndFinalizeRoutes(page, state);
    await installProtocolRoutes(page, state, { uploads, holdFirstChunkMs: 900 });

    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");
    const fileBuffer = await fs.readFile(LIBRARY_IMAGE);
    const name = `protocol-abort-${Date.now()}.png`;
    await page.locator(".media-library-upload input[type=file]").setInputFiles({
      name,
      mimeType: "image/png",
      buffer: fileBuffer,
    });
    await expect(page.locator(".library-uploader-row").filter({ hasText: name })).toContainText(
      /Uploading|Preparing/,
    );
    await expect.poll(() => uploads.has(name), { timeout: 10_000 }).toBe(true);
    const upload = uploads.get(name);
    expect(upload).toBeDefined();
    await page.goto("/admin");
    await expect.poll(() => state.deletes, { timeout: 10_000 }).toContain(upload?.uploadId);
    await page.waitForTimeout(1000);
  });

  test("deletes an active session when the server rejects a chunk hash", async ({ page }) => {
    await login(page);
    const state = harness();
    const uploads = new Map<string, UploadState>();
    await installLibraryAndFinalizeRoutes(page, state);
    await installProtocolRoutes(page, state, { uploads, hashMismatch: true });

    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");
    const name = `protocol-hash-${Date.now()}.png`;
    await page.locator(".media-library-upload input[type=file]").setInputFiles({
      name,
      mimeType: "image/png",
      buffer: await fs.readFile(LIBRARY_IMAGE),
    });
    const row = page.locator(".library-uploader-row").filter({ hasText: name });
    await expect(row).toContainText("The upload could not be verified. Try again.");
    const upload = uploads.get(name);
    expect(upload).toBeDefined();
    expect(state.deletes).toContain(upload?.uploadId);
    expect(state.deletes).toEqual([upload?.uploadId]);
    expect(upload?.completeCalled).toBe(false);
  });

  test("supports concurrent uploads across two tabs", async ({ page, context }) => {
    await login(page);
    const secondPage = await context.newPage();
    try {
      const state = harness();
      const uploads = new Map<string, UploadState>();
      await installLibraryAndFinalizeRoutes(page, state);
      await installProtocolRoutes(page, state, { uploads });
      await installLibraryAndFinalizeRoutes(secondPage, state);
      await installProtocolRoutes(secondPage, state, { uploads });

      await page.goto("/admin/media/library");
      await secondPage.goto("/admin/media/library");
      await page.waitForLoadState("networkidle");
      await secondPage.waitForLoadState("networkidle");
      const fileBuffer = await fs.readFile(LIBRARY_IMAGE);
      const firstName = `protocol-tab-a-${Date.now()}.png`;
      const secondName = `protocol-tab-b-${Date.now()}.png`;
      await Promise.all([
        page.locator(".media-library-upload input[type=file]").setInputFiles({
          name: firstName,
          mimeType: "image/png",
          buffer: fileBuffer,
        }),
        secondPage.locator(".media-library-upload input[type=file]").setInputFiles({
          name: secondName,
          mimeType: "image/png",
          buffer: fileBuffer,
        }),
      ]);
      await expect(page.locator(".library-uploader-row")).toHaveCount(0, { timeout: 30_000 });
      await expect(secondPage.locator(".library-uploader-row")).toHaveCount(0, { timeout: 30_000 });
      expect(uploads.get(firstName)?.completed).toBe(true);
      expect(uploads.get(secondName)?.completed).toBe(true);
      expect(uploads.get(firstName)?.uploadId).not.toBe(uploads.get(secondName)?.uploadId);
      expect(state.deletes).toEqual([]);
      expect(
        state.requests.filter(
          (request) => request.method === "POST" && request.path === "/media/uploads",
        ),
      ).toHaveLength(2);
    } finally {
      await secondPage.close();
    }
  });

  test("fails closed when a legacy media page response uses removed aliases", async ({ page }) => {
    await login(page);
    await page.route("**/api/admin/media", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            homeBackground: null,
            adminBackground: null,
            adminDelivery: null,
            homePicker: { data: null, unavailable: true },
            adminPicker: { data: null, unavailable: true },
            pickerTags: { data: null, unavailable: true },
            mediaSettings: null,
            uploadMaxParallel: 3,
            upload_timeout_ms: 90_000,
          },
        }),
      });
    });
    await page.goto("/admin/media");
    await expect(page.locator(".admin-unavailable")).toContainText(
      "The media page could not be loaded right now.",
    );
  });
});
