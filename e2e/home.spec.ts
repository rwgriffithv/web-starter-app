import { test, expect } from "@playwright/test";

test("home page loads with title and feature cards", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveText(
    "A production-ready Next.js starter with media, speech, messages, and agentic development.",
  );
  const cards = page.locator(".card");
  await expect(cards.first()).toBeVisible();
  await expect(cards).toHaveCount(6);
});

test("navigation links work", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Features", exact: true }).click();
  await expect(page).toHaveURL("/features");
  await expect(page.locator("h1")).toHaveText("Features");
});

test("login link visible in header", async ({ page }) => {
  await page.goto("/");
  const signIn = page.getByRole("link", { name: "Sign In" });
  await expect(signIn).toBeVisible();
});

test("reduced-motion preference disables non-essential transitions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".btn").first()).toHaveCSS("transition-property", "none");
});
