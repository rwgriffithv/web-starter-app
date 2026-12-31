import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

async function loginAs(page: Page, username: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", username);
  await page.fill("input[name=password]", password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

test("admin mints a one-time verification link and the identity is marked verified", async ({
  page,
  browser,
}) => {
  page.on("dialog", (dialog) => dialog.accept());

  const username = `verify${Date.now().toString(36)}`;
  const password = "verify-password-1";

  await loginAs(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/users");
  await page.fill("#new-user-username", username);
  await page.fill("#new-user-name", "Verify Me");
  await page.fill("#new-user-password", password);
  await page.getByRole("button", { name: "Create user" }).click();

  const row = page.locator("tr", { hasText: username });
  await expect(row).toBeVisible();

  // Mint the one-time link (generic account token, purpose `verify`).
  await row.getByRole("button", { name: "Verification link" }).click();
  const link = row.getByRole("link", { name: "Open one-time verification link" });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  expect(href).toContain("/verify?token=");

  // The target confirms it on the public page.
  const visitor = await browser.newPage();
  await visitor.goto(href!);
  await visitor.getByRole("button", { name: "Verify account" }).click();
  await expect(visitor.getByText(`Verified ${username}`)).toBeVisible();
  await visitor.close();

  // The app-side effect is visible in the admin list.
  await page.goto("/admin/users");
  const verifiedRow = page.locator("tr", { hasText: username });
  await expect(verifiedRow).toContainText("verified");

  // The token is single-use: reopening the same link fails generically.
  const reuse = await browser.newPage();
  await reuse.goto(href!);
  await reuse.getByRole("button", { name: "Verify account" }).click();
  await expect(reuse.getByText("This link is invalid or has expired.")).toBeVisible();
  await reuse.close();

  // Cleanup: remove the user entirely.
  await verifiedRow.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator("tr", { hasText: username })).toHaveCount(0);
});
