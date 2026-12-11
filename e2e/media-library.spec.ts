import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";

// Requires auth and media: `npm run dev` (or the deployed stack) and a seeded
// admin. This test exercises media_upload, media_read_namespace, and
// media_read_asset; the admin background test covers media_read_reference.
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = mediaAdminCredentials();
const LIBRARY_IMAGE = path.resolve("test-assets/home-background.png");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

test.describe.configure({ mode: "serial" });

test.describe("media library", () => {
  test("admin uploads with tus and reads the grid with one namespace capability", async ({ page }) => {
    await login(page);
    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");

    const name = `library-${Date.now()}.png`;
    await page.locator("input[type=file]").setInputFiles({
      name,
      mimeType: "image/png",
      buffer: await fs.readFile(LIBRARY_IMAGE),
    });

    const item = page.getByRole("link", { name: new RegExp(name) });
    await expect(item).toBeVisible({ timeout: 30000 });

    // Every item in the grid shares the namespace-scoped capability.
    const urls = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>(".media-background-preview"))
        .map((element) => element.style.backgroundImage)
        .filter((value) => value.length > 0),
    );
    expect(urls.length).toBeGreaterThan(0);
    const capabilities = new Set(
      urls.map((value) => {
        const match = value.match(/url\(["']?(.*?)["']?\)/);
        return match?.[1] ? new URL(match[1], page.url()).searchParams.get("cap") : null;
      }),
    );
    expect(capabilities.size).toBe(1);
    expect([...capabilities][0]).toBeTruthy();

    await item.click();
    await expect(page).toHaveURL(/\/admin\/media\/asset\/[a-f0-9]{64}$/);

    const detail = page.locator(`img[alt="${name}"]`);
    await expect(detail).toBeVisible({ timeout: 15000 });
    const src = await detail.getAttribute("src");
    expect(src).toContain("/media/private/");
    expect(src).toContain("cap=");

    const unsigned = (src ?? "").replace(/\?.*$/, "");
    const direct = await page.request.get(unsigned);
    expect(direct.status()).toBe(401);
  });
});
