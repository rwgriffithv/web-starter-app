import path from "node:path";
import { test, expect, type Page } from "@playwright/test";

// Requires the media service: `npm run media:dev` (with the matching
// MEDIA_SERVICE_URL/MEDIA_API_TOKEN in the environment) and a seeded admin.
const ADMIN_USERNAME =
  process.env.MEDIA_E2E_ADMIN_USERNAME || process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD =
  process.env.MEDIA_E2E_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || "admin";
const HOME_IMAGE = path.resolve("test-assets/home-background.png");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

// Both tests upload the same bytes (same media hash); serial mode keeps one
// test's cleanup from purging media the other is still using.
test.describe.configure({ mode: "serial" });

test.describe("media backgrounds", () => {
  test("admin uploads a public home background and an anonymous visitor sees it", async ({ page, browser }) => {
    await login(page);
    await page.goto("/admin/settings");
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

    await page.goto("/admin/settings");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Remove home background" }).click();
    const homeAfter = page.locator("div", { hasText: "Home Page Background" }).last();
    await expect(homeAfter.locator(".media-background-preview")).toHaveCount(0, { timeout: 15000 });
  });

  test("admin uploads a private admin background served through a signed URL", async ({ page, browser }) => {
    await login(page);
    await page.goto("/admin/settings");
    await page.waitForLoadState("networkidle");
    const adminSection = page.locator("div", { hasText: "Admin Background" }).last();
    await adminSection.locator("input[type=file]").setInputFiles(HOME_IMAGE);
    await expect(adminSection.locator(".media-background-preview")).toBeVisible({ timeout: 15000 });

    await page.goto("/admin");
    const background = page.locator(".media-background");
    await expect(background).toBeVisible();
    await expect(background).toHaveCSS("background-image", /\/media\/private\/.*exp=\d+&sig=/);

    const stored = await page.evaluate(async () => {
      const response = await fetch("/admin/settings");
      return response.text();
    });
    const signed = stored.match(/\/media\/private\/[^")\s]+/)?.[0] ?? "";
    expect(signed).not.toBe("");
    const unsigned = signed.replace(/\?.*$/, "");
    const direct = await page.request.get(unsigned);
    expect(direct.status()).toBe(401);

    const visitor = await browser.newPage();
    await visitor.goto("/admin");
    await expect(visitor).toHaveURL("/login");
    await visitor.close();

    await page.goto("/admin/settings");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Remove admin background" }).click();
    const adminAfter = page.locator("div", { hasText: "Admin Background" }).last();
    await expect(adminAfter.locator(".media-background-preview")).toHaveCount(0, { timeout: 15000 });
  });
});
