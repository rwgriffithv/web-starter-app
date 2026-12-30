import { test, expect, type Page } from "@playwright/test";
import { adminCredentials } from "./credentials";

const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } =
  adminCredentials();

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

test("redirects to login with a deep link when accessing admin without auth", async ({
  page,
}) => {
  await page.goto("/admin");
  await expect(page).toHaveURL("/login?redirect=/admin");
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
  await expect(statCards).toHaveCount(7);
  await expect(page.locator("table")).toBeVisible();
});

test("home header shows the signed-in user and signs out", async ({ page }) => {
  await login(page);
  await page.goto("/");
  const header = page.locator(".site-header");
  await expect(page.locator(".user-marker")).toContainText(ADMIN_USERNAME);
  await header.getByRole("button", { name: "Sign Out" }).click();
  await expect(page).toHaveURL("/");
  await expect(header.getByRole("link", { name: "Sign In" })).toBeVisible();
});

test("admin dashboard keeps the header session controls", async ({ page }) => {
  await login(page);
  const header = page.locator(".site-header");
  await expect(header.getByRole("button", { name: "Sign Out" })).toBeVisible();
});
