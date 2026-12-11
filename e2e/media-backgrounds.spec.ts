import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";

// Requires the media service: `npm run media:dev` (with the matching
// MEDIA_SERVICE_URL/MEDIA_API_TOKEN in the environment) and a seeded admin.
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = mediaAdminCredentials();
const HOME_IMAGE = path.resolve("test-assets/home-background.png");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

// These tests upload the same bytes; the media service stores one blob but a
// distinct asset per upload. Serial mode keeps one test's cleanup from
// removing a reference another test is still using.
test.describe.configure({ mode: "serial" });

test.describe("media backgrounds", () => {
  test("admin uploads a public home background and an anonymous visitor sees it", async ({ page, browser }) => {
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = page.locator("div", { hasText: "Home Page Background" }).last();
    await homeSection.locator("input[type=file]").setInputFiles(HOME_IMAGE);
    await expect(homeSection.locator(".media-background-preview")).toBeVisible({ timeout: 15000 });

    const visitor = await browser.newPage();
    await visitor.goto("/");
    const background = visitor.locator(".media-background");
    await expect(background).toBeVisible();
    await expect(background).toHaveCSS("background-image", /\/media\/public\//);
    await visitor.close();

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    // Dismissing the confirmation must keep the background.
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(homeSection.locator(".media-background-preview")).toBeVisible();
    // Accepting it removes the reference.
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove home background" }).click();
    const homeAfter = page.locator("div", { hasText: "Home Page Background" }).last();
    await expect(homeAfter.locator(".media-background-preview")).toHaveCount(0, { timeout: 15000 });
  });

  test("admin uploads a private admin background served through a read capability", async ({ page, browser }) => {
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const adminSection = page.locator("div", { hasText: "Admin Background" }).last();
    await adminSection.locator("input[type=file]").setInputFiles(HOME_IMAGE);
    await expect(adminSection.locator(".media-background-preview")).toBeVisible({ timeout: 15000 });

    await page.goto("/admin");
    const background = page.locator(".media-background");
    await expect(background).toBeVisible();
    await expect(background).toHaveCSS("background-image", /\/media\/private\/.*cap=/);

    const stored = await page.evaluate(async () => {
      const response = await fetch("/admin/media");
      return response.text();
    });
    const privateUrl = stored.match(/\/media\/private\/[^")\s]+/)?.[0] ?? "";
    expect(privateUrl).toContain("cap=");
    const unsigned = privateUrl.replace(/\?.*$/, "");
    const direct = await page.request.get(unsigned);
    expect(direct.status()).toBe(401);

    const visitor = await browser.newPage();
    await visitor.goto("/admin");
    await expect(visitor).toHaveURL("/login");
    await visitor.close();

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove admin background" }).click();
    const adminAfter = page.locator("div", { hasText: "Admin Background" }).last();
    await expect(adminAfter.locator(".media-background-preview")).toHaveCount(0, { timeout: 15000 });
  });

  test("the uploader rejects GIF before uploading", async ({ page }) => {
    await login(page);
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = page.locator("div", { hasText: "Home Page Background" }).last();
    await homeSection.locator("input[type=file]").setInputFiles({
      name: "anim.gif",
      mimeType: "image/gif",
      buffer: Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff", "binary"),
    });
    await expect(homeSection.getByText(/GIF is not supported/)).toBeVisible();
    await expect(homeSection.locator(".media-background-preview")).toHaveCount(0);
  });
});
