import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";
import {
  acquireBackgroundMediaLock,
  assertSharedCapability,
  collectHydrationWarnings,
  collectMediaUrls,
  unsignedPath,
} from "./support/media";

// Requires the media service: `npm run media:dev` (with the matching
// MEDIA_SERVICE_URL/MEDIA_API_TOKEN in the environment) and a seeded admin.
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } =
  mediaAdminCredentials();
const HOME_IMAGE = path.resolve("test-assets/home-background.png");
const SAMPLE_VIDEO = path.resolve("test-assets/sample-video.mp4");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

function adminMediaSection(page: Page, heading: string) {
  return page
    .getByRole("heading", { name: heading, exact: true })
    .locator("..");
}

// These tests upload the same bytes; the media service stores one blob but a
// distinct asset per upload. Serial mode keeps one test's cleanup from
// removing a reference another test is still using.
test.describe.configure({ mode: "serial" });
let releaseBackgroundLock: (() => void) | null = null;
test.beforeAll(async () => {
  test.setTimeout(240_000);
  releaseBackgroundLock = await acquireBackgroundMediaLock();
});
test.afterAll(() => {
  releaseBackgroundLock?.();
  releaseBackgroundLock = null;
});

test.describe("media backgrounds", () => {
  test("admin uploads a public home background as a responsive picture and an anonymous visitor sees it", async ({
    page,
    browser,
  }) => {
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = adminMediaSection(page, "Home Page Background");
    const picker = homeSection.locator(".media-picker");
    await expect(picker).toHaveAttribute("data-target", "home");
    await expect(picker).toHaveAttribute("data-visibility", "public");
    await expect(picker.getByText(/Target:/)).toContainText(
      "Home Page Background",
    );
    await expect(picker.getByRole("tab", { name: "Upload" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(picker.getByRole("tab", { name: "Browse" })).toBeVisible();
    await homeSection.locator("input[type=file]").setInputFiles(HOME_IMAGE);
    const preview = homeSection.locator(".media-background-preview");
    await expect(preview).toBeVisible({ timeout: 15000 });
    await expect(homeSection.getByText("Upload complete.")).toBeVisible();
    await expect(preview.locator(".media-background-picture")).toHaveCSS(
      "position",
      "absolute",
    );
    await expect(preview.locator(".media-background-picture img")).toHaveCSS(
      "object-fit",
      "cover",
    );

    const previewSources = preview.locator("picture source");
    await expect(previewSources).toHaveCount(2);
    expect(
      await previewSources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["image/avif", "image/webp"]);
    const previewImg = preview.locator("picture img");
    await expect(previewImg).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );
    expect(await previewImg.getAttribute("srcset")).toMatch(/\d+w/);
    expect(
      await preview.evaluate(
        (element) => getComputedStyle(element).backgroundImage,
      ),
    ).toBe("none");

    const visitor = await browser.newPage();
    await visitor.goto("/");
    const background = visitor.locator(".media-background");
    await expect(background).toBeVisible();
    await expect(background.locator(".media-background-picture")).toHaveCSS(
      "position",
      "absolute",
    );
    await expect(background.locator(".media-background-picture img")).toHaveCSS(
      "object-fit",
      "cover",
    );
    const visitorSources = background.locator("picture source");
    await expect(visitorSources).toHaveCount(2);
    expect(
      await visitorSources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["image/avif", "image/webp"]);
    const visitorImg = background.locator("picture img");
    await expect(visitorImg).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );
    expect(
      await background.evaluate(
        (element) => getComputedStyle(element).backgroundImage,
      ),
    ).toBe("none");
    // The AVIF source is a public width-descriptor URL and resolves on demand.
    const avifSrcSet = await visitorSources.first().getAttribute("srcset");
    expect(avifSrcSet).toMatch(
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.avif \d+w/,
    );
    const firstAvif =
      (avifSrcSet ?? "").split(",")[0]?.trim().split(/\s+/)[0] ?? "";
    const avifResponse = await visitor.request.get(firstAvif);
    expect(avifResponse.status()).toBe(200);
    expect(avifResponse.headers()["content-type"]).toContain("image/avif");
    await visitor.close();

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    // Dismissing the confirmation must keep the background.
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(
      adminMediaSection(page, "Home Page Background").locator(
        ".media-background-preview",
      ),
    ).toBeVisible();
    // Accepting it removes the reference.
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(
      adminMediaSection(page, "Home Page Background").locator(
        ".media-background-preview",
      ),
    ).toHaveCount(0, { timeout: 15000 });
    expect(hydrationWarnings).toEqual([]);
  });

  test("admin uploads a private video background served through one read capability", async ({
    page,
    browser,
  }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const adminSection = adminMediaSection(page, "Admin Background");
    const adminPicker = adminSection.locator(".media-picker");
    await expect(adminPicker).toHaveAttribute("data-target", "admin");
    await expect(adminPicker).toHaveAttribute("data-visibility", "private");
    await expect(adminPicker.getByText(/Target:/)).toContainText(
      "Admin Background",
    );
    await expect(adminPicker.getByText(/Upload visibility:/)).toContainText("Private");
    await expect(adminSection).toContainText("Uploads here are stored as private.");
    await adminSection.locator("input[type=file]").setInputFiles(SAMPLE_VIDEO);
    const preview = adminSection.locator(".media-background-preview");
    await expect(preview).toBeVisible({ timeout: 30000 });
    await expect(adminSection.getByText("Upload complete.")).toBeVisible();
    const shellBackground = page.locator(".media-background");
    await expect(shellBackground).toBeVisible({ timeout: 15000 });

    // The poster is generated at ingest, gated by the same capability.
    await expect(
      preview.locator(".media-video-poster-static img"),
    ).toHaveAttribute(
      "src",
      /\/media\/private\/[a-f0-9]{64}\/poster\.jpg\?cap=/,
    );
    const pendingCapability = assertSharedCapability(
      await collectMediaUrls(preview),
      page.url(),
    );

    // Status polling transitions the preview to ready derivatives without a
    // manual reload or a fresh capability.
    await expect(preview.locator(".media-background-video")).toHaveCSS(
      "position",
      "absolute",
    );
    const previewVideo = preview.locator("video");
    await expect(previewVideo).toBeVisible({ timeout: 60000 });
    await expect(previewVideo).toHaveCSS("object-fit", "cover");
    const previewSources = previewVideo.locator("source");
    await expect(previewSources).toHaveCount(2, { timeout: 60000 });
    expect(
      await previewSources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["video/webm", "video/mp4"]);
    const previewSrcs = await previewSources.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("src") ?? ""),
    );
    expect(previewSrcs[0]).toMatch(
      /\/media\/private\/[a-f0-9]{64}\/av1\.webm\?cap=/,
    );
    expect(previewSrcs[1]).toMatch(
      /\/media\/private\/[a-f0-9]{64}\/h264\.mp4\?cap=/,
    );
    expect(previewSrcs.every((src) => !src.includes("original."))).toBe(true);
    await expect(previewVideo).toHaveAttribute(
      "poster",
      /\/media\/private\/[a-f0-9]{64}\/poster\.jpg\?cap=/,
    );
    expect(
      await previewVideo.evaluate((element: HTMLVideoElement) =>
        element.canPlayType("video/webm"),
      ),
    ).not.toBe("");

    const overlay = preview.locator(".media-video-poster");
    await expect(overlay).toHaveAttribute("data-hydrated", "true");
    expect(
      await overlay
        .locator("picture source")
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute("type")),
        ),
    ).toEqual(["image/avif", "image/webp"]);
    await expect(overlay.locator("img")).toHaveAttribute(
      "src",
      /\/media\/private\/[a-f0-9]{64}\/poster\.jpg\?cap=/,
    );
    const previewUrls = await collectMediaUrls(preview);
    expect(assertSharedCapability(previewUrls, page.url())).toBe(
      pendingCapability,
    );

    // The persistent admin shell updates in place from the shared store with
    // the same asset and freshly minted private capability.
    await expect(shellBackground.locator(".media-background-video")).toHaveCSS(
      "position",
      "absolute",
    );
    const shellSources = shellBackground.locator("video source");
    await expect(shellSources).toHaveCount(2, { timeout: 60000 });
    const previewAssetId = previewSrcs[0]?.match(
      /\/media\/private\/([a-f0-9]{64})\//,
    )?.[1];
    expect(previewAssetId).toBeTruthy();
    const shellSrcs = await shellSources.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("src") ?? ""),
    );
    expect(shellSrcs[0]).toMatch(
      new RegExp(`^/media/private/${previewAssetId}/av1\\.webm\\?cap=`),
    );
    expect(shellSrcs[1]).toMatch(
      new RegExp(`^/media/private/${previewAssetId}/h264\\.mp4\\?cap=`),
    );
    const shellUrls = await collectMediaUrls(shellBackground);
    expect(assertSharedCapability(shellUrls, page.url())).toBe(
      pendingCapability,
    );

    await page.goto("/admin");
    const background = page.locator(".media-background");
    await expect(background).toBeVisible();
    expect(
      await background.evaluate(
        (element) => getComputedStyle(element).backgroundImage,
      ),
    ).toBe("none");
    await expect(background.locator(".media-background-video")).toHaveCSS(
      "position",
      "absolute",
    );
    const pageVideo = background.locator("video");
    await expect(pageVideo).toHaveCSS("object-fit", "cover");
    await expect(pageVideo.locator("source")).toHaveCount(2, {
      timeout: 15000,
    });
    const pageUrls = await collectMediaUrls(background);
    assertSharedCapability(pageUrls, page.url());
    const videoUrl = pageUrls.find((url) => url.includes("/av1.webm?cap="));
    expect(videoUrl).toBeTruthy();
    const direct = await page.request.get(unsignedPath(videoUrl!, page.url()));
    expect(direct.status()).toBe(401);

    const visitor = await browser.newPage();
    await visitor.goto("/admin");
    await expect(visitor).toHaveURL("/login?redirect=/admin");
    await visitor.close();

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    await expect(page.locator(".media-background")).toBeVisible({
      timeout: 15000,
    });
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove admin background" }).click();
    await expect(
      adminMediaSection(page, "Admin Background").locator(
        ".media-background-preview",
      ),
    ).toHaveCount(0, { timeout: 15000 });
    await expect(page.locator(".media-background")).toHaveCount(0, {
      timeout: 15000,
    });
    expect(hydrationWarnings).toEqual([]);
  });

  test("the picker rejects GIF, SVG, and audio before uploading", async ({
    page,
  }) => {
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = adminMediaSection(page, "Home Page Background");
    const input = homeSection.locator("input[type=file]");
    await input.setInputFiles({
      name: "anim.gif",
      mimeType: "image/gif",
      buffer: Buffer.from(
        "GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff",
        "binary",
      ),
    });
    await expect(homeSection.getByText(/GIF is not supported/)).toBeVisible();
    await input.setInputFiles({
      name: "icon.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    });
    await expect(homeSection.getByText(/SVG is not supported/)).toBeVisible();
    await input.setInputFiles({
      name: "track.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "binary"),
    });
    await expect(
      homeSection.getByText(/Only images and videos are allowed/),
    ).toBeVisible();
    await expect(homeSection.locator(".media-background-preview")).toHaveCount(
      0,
    );
    await expect(
      homeSection.locator(".action-pending, .action-success"),
    ).toHaveCount(0);
    expect(hydrationWarnings).toEqual([]);
  });
});
