import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = adminCredentials();

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

test("admin sessions page probes the current session", async ({ page }) => {
  await login(page);
  await page.goto("/admin/sessions");
  await expect(page.getByRole("heading", { name: "Sessions" })).toBeVisible();

  await page.getByRole("button", { name: "Check session" }).click();
  await expect(page.getByText(`Authenticated as ${ADMIN_USERNAME} (admin).`)).toBeVisible();

  // The list comes from the auth service; the admin's own session must be
  // marked current.
  await expect(page.locator("table")).toBeVisible();
  await expect(page.getByText("current", { exact: true })).toBeVisible();
});
