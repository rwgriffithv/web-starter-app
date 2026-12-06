import { test, expect, type Page } from "@playwright/test";

const ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin-password";

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

test("redirects to login when accessing admin without auth", async ({ page }) => {
  await page.goto("/admin");
  await expect(page).toHaveURL("/login");
});

test("login with valid credentials redirects to admin", async ({ page }) => {
  await login(page);
});

test("login with invalid credentials shows error", async ({ page }) => {
  await page.goto("/login");
  await page.fill("input[name=username]", "wrong-user");
  await page.fill("input[name=password]", "wrong");
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page.getByText("Invalid username or password.")).toBeVisible();
});

test("admin dashboard shows stats and user table", async ({ page }) => {
  await login(page);
  const statCards = page.locator(".stat-card");
  await expect(statCards).toHaveCount(3);
  await expect(page.locator("table")).toBeVisible();
});
