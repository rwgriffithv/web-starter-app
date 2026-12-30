import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";
import {
  acquireBackgroundMediaLock,
  assertSharedCapability,
  collectHydrationWarnings,
  collectMediaUrls,
} from "./support/media";

// Requires the media and auth services: `npm run dev` or the E2E wrapper, plus
// a seeded admin. These specs exercise the reusable Upload/Browse picker,
// library tags/search, visibility separation, target tag clearing, and
// reference-owned cleanup semantics.
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = mediaAdminCredentials();
const PICKER_IMAGE = path.resolve("test-assets/home-background.png");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

function mediaSection(page: Page, title: "Home Page Background" | "Admin Background"): Locator {
  return page.getByRole("heading", { name: title, exact: true }).locator("..");
}

function picker(page: Page, target: "home" | "admin"): Locator {
  return mediaSection(
    page,
    target === "home" ? "Home Page Background" : "Admin Background",
  ).locator(".media-picker");
}

async function uploadLibraryItem(
  page: Page,
  visibility: "public" | "private",
  name: string,
): Promise<{ link: Locator; card: Locator }> {
  await page.goto(
    visibility === "public"
      ? "/admin/media/library?visibility=public"
      : "/admin/media/library",
  );
  await page.waitForLoadState("networkidle");
  await expect(page.locator(".media-library-tab[aria-current=page]")).toHaveText(
    visibility === "public" ? "Public" : "Private",
  );
  await page.locator(".media-library-upload input[type=file]").setInputFiles({
    name,
    mimeType: "image/png",
    buffer: await fs.readFile(PICKER_IMAGE),
  });
  const link = page.getByRole("link", { name, exact: true });
  await expect(link).toBeVisible({ timeout: 30000 });
  const card = page.locator(".media-library-card").filter({ has: link });
  return { link, card };
}

async function createTag(page: Page, name: string): Promise<void> {
  const panel = page.locator(".media-tag-panel");
  await panel.getByLabel("New tag name").fill(name);
  await panel.getByRole("button", { name: "Create tag" }).click();
  await expect(panel.getByText("Tag created.")).toBeVisible();
  await expect(panel.getByLabel(`Rename tag ${name}`)).toBeVisible();
}

async function deleteTag(page: Page, name: string): Promise<void> {
  const panel = page.locator(".media-tag-panel");
  await panel.getByLabel("Search tags").fill(name);
  await panel.getByRole("button", { name: /^Search$/ }).click();
  await expect(panel.getByLabel(`Rename tag ${name}`)).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await panel.getByRole("button", { name: `Delete tag ${name}` }).click();
  await expect(panel.getByText("Tag deleted.")).toBeVisible();
}

async function searchLibraryFilename(page: Page, name: string): Promise<Locator> {
  const filters = page.locator(".media-library-filters");
  await filters.getByLabel("Search filename").fill(name);
  await filters.getByRole("button", { name: "Search" }).click();
  const link = page.getByRole("link", { name, exact: true });
  await expect(link).toBeVisible({ timeout: 15000 });
  return page.locator(".media-library-card").filter({ has: link });
}

async function deleteCard(page: Page, card: Locator): Promise<void> {
  page.once("dialog", (dialog) => dialog.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0, { timeout: 15000 });
}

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

test.describe("media picker", () => {
  test("picker upload tags the new library entry, clears upload tag selection, and leaves target tags empty", async ({ page }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    const stamp = Date.now();
    const tagName = `picker-upload-tag-${stamp}`;
    const fileName = `picker-upload-${stamp}.png`;

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    await createTag(page, tagName);

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = mediaSection(page, "Home Page Background");
    const homePicker = picker(page, "home");
    await expect(homePicker).toHaveAttribute("data-target", "home");
    await expect(homePicker).toHaveAttribute("data-visibility", "public");
    await expect(homePicker.getByRole("tab", { name: "Upload" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await homePicker
      .getByLabel("Search tags for new Home Page Background upload")
      .fill(tagName);
    await homePicker.getByRole("button", { name: "Search tags" }).click();
    const uploadTag = homePicker.getByLabel(
      `Tag ${tagName} for new Home Page Background upload`,
    );
    await expect(uploadTag).toBeVisible();
    await uploadTag.check();
    await expect(uploadTag).toBeChecked();

    await homePicker.locator("input[type=file]").setInputFiles({
      name: fileName,
      mimeType: "image/png",
      buffer: await fs.readFile(PICKER_IMAGE),
    });
    await expect(homePicker.getByText("Upload complete.")).toBeVisible({
      timeout: 30000,
    });
    await expect(uploadTag).not.toBeChecked();

    const preview = homeSection.locator(".media-background-preview");
    await expect(preview).toBeVisible({ timeout: 15000 });
    await expect(preview.locator("picture img")).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    const card = await searchLibraryFilename(page, fileName);
    await expect(card.getByLabel(`Tags for ${fileName}`, { exact: true })).toContainText(tagName);

    const tagFilter = page.locator(".media-tag-filter");
    await tagFilter.getByLabel("Search filter tags").fill(tagName);
    await tagFilter.getByRole("button", { name: "Search tags" }).click();
    const tagOption = tagFilter
      .locator(".media-tag-option")
      .filter({ hasText: tagName });
    await expect(tagOption).toContainText("1 namespace-wide reference");

    await deleteCard(page, card);

    // The library reference was removed, but the background target still
    // references the asset; its tags never carried over, so the count is 0.
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    await expect(
      mediaSection(page, "Home Page Background").locator(".media-background-preview"),
    ).toBeVisible();
    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    await page.locator(".media-tag-filter").getByLabel("Search filter tags").fill(tagName);
    await page.locator(".media-tag-filter").getByRole("button", { name: "Search tags" }).click();
    await expect(
      page
        .locator(".media-tag-filter .media-tag-option")
        .filter({ hasText: tagName }),
    ).toContainText("0 namespace-wide references");

    await deleteTag(page, tagName);

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(
      mediaSection(page, "Home Page Background").locator(".media-background-preview"),
    ).toHaveCount(0, { timeout: 15000 });
    expect(hydrationWarnings).toEqual([]);
  });

  test("picker browse enforces visibility, searches filenames/tags/kinds, and selects without copying tags", async ({ page }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    const stamp = Date.now();
    const tagName = `picker-browse-tag-${stamp}`;
    const publicName = `picker-public-${stamp}.png`;
    const privateName = `picker-private-${stamp}.png`;

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    await createTag(page, tagName);
    await uploadLibraryItem(page, "private", privateName);
    const publicUpload = await uploadLibraryItem(page, "public", publicName);

    await publicUpload.card
      .getByRole("button", { name: `Edit tags for ${publicName}` })
      .click();
    const assignment = publicUpload.card.getByRole("group", {
      name: `Choose tags for ${publicName}`,
    });
    const tagInput = assignment.getByLabel("Add tag");
    await tagInput.fill(tagName);
    await tagInput.press("Enter");
    await expect(assignment.getByRole("button", { name: `Remove tag ${tagName}` })).toBeVisible();
    await assignment.getByRole("button", { name: "Save tags" }).click();
    await expect(
      publicUpload.card.getByRole("button", { name: `Edit tags for ${publicName}` }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(publicUpload.card.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      tagName,
    );

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = mediaSection(page, "Home Page Background");
    const homePicker = picker(page, "home");
    await homePicker.getByRole("tab", { name: "Browse" }).click();

    const search = homePicker.getByLabel("Search public media filenames");
    await search.fill(privateName);
    await homePicker.getByRole("button", { name: /^Search$/ }).click();
    await expect(homePicker.getByText("No matches for the active filters.")).toBeVisible();
    await expect(
      homePicker.getByRole("button", { name: `Select ${privateName}` }),
    ).toHaveCount(0);

    await search.fill(publicName);
    await homePicker.getByRole("button", { name: /^Search$/ }).click();
    const publicSelect = homePicker.getByRole("button", {
      name: `Select ${publicName}`,
    });
    await expect(publicSelect).toBeVisible();
    await expect(homePicker.locator(".media-picker-item")).toContainText(tagName);

    const browseTagFilter = homePicker.locator(".media-tag-filter");
    await browseTagFilter.getByLabel("Search tags to filter browse").fill(tagName);
    await browseTagFilter.getByRole("button", { name: "Search tags" }).click();
    const browseTagOption = browseTagFilter
      .locator(".media-tag-option")
      .filter({ hasText: tagName });
    await expect(browseTagOption).toBeVisible();
    await browseTagOption.click();
    await expect(homePicker.locator(".media-picker-active-filter")).toContainText(tagName);
    await expect(publicSelect).toBeVisible();

    await homePicker.getByLabel("Include image media").uncheck();
    await homePicker.getByRole("button", { name: /^Search$/ }).click();
    await expect(homePicker.getByText("No matches for the active filters.")).toBeVisible();
    await expect(publicSelect).toHaveCount(0);
    await homePicker.getByLabel("Include image media").check();
    await homePicker.getByRole("button", { name: /^Search$/ }).click();
    await expect(publicSelect).toBeVisible();

    await publicSelect.click();
    await expect(homePicker.getByText(`Selected ${publicName}.`)).toBeVisible();
    const publicPreview = homeSection.locator(".media-background-preview");
    await expect(publicPreview).toBeVisible({ timeout: 15000 });
    await expect(publicPreview.locator("picture img")).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );

    // Selection rewrites only the target reference with tags: [], so the
    // namespace-wide tag count remains the single library reference.
    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    const tagFilter = page.locator(".media-tag-filter");
    await tagFilter.getByLabel("Search filter tags").fill(tagName);
    await tagFilter.getByRole("button", { name: "Search tags" }).click();
    await expect(
      tagFilter.locator(".media-tag-option").filter({ hasText: tagName }),
    ).toContainText("1 namespace-wide reference");

    // The private target picker rejects public entries and lists private ones.
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const adminSection = mediaSection(page, "Admin Background");
    const adminPicker = picker(page, "admin");
    await adminPicker.getByRole("tab", { name: "Browse" }).click();
    const adminSearch = adminPicker.getByLabel("Search private media filenames");
    await adminSearch.fill(publicName);
    await adminPicker.getByRole("button", { name: /^Search$/ }).click();
    await expect(adminPicker.getByText("No matches for the active filters.")).toBeVisible();
    await expect(
      adminPicker.getByRole("button", { name: `Select ${publicName}` }),
    ).toHaveCount(0);

    await adminSearch.fill(privateName);
    await adminPicker.getByRole("button", { name: /^Search$/ }).click();
    const privateSelect = adminPicker.getByRole("button", {
      name: `Select ${privateName}`,
    });
    await expect(privateSelect).toBeVisible();
    await privateSelect.click();
    await expect(adminPicker.getByText(`Selected ${privateName}.`)).toBeVisible();
    const adminPreview = adminSection.locator(".media-background-preview");
    await expect(adminPreview).toBeVisible({ timeout: 15000 });
    const adminUrls = await collectMediaUrls(adminPreview);
    const adminCapability = assertSharedCapability(adminUrls, page.url());
    const shellBackground = page.locator(".media-background");
    await expect(shellBackground).toBeVisible({ timeout: 15000 });
    const previewImg = adminPreview.locator("picture img");
    await expect(previewImg).toBeVisible();
    const previewSrc = await previewImg.getAttribute("src");
    await expect(shellBackground.locator("picture img")).toHaveAttribute("src", previewSrc ?? "");
    const shellUrls = await collectMediaUrls(shellBackground);
    expect(assertSharedCapability(shellUrls, page.url())).toBe(adminCapability);

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove admin background" }).click();
    await expect(
      mediaSection(page, "Admin Background").locator(".media-background-preview"),
    ).toHaveCount(0, { timeout: 15000 });
    await expect(shellBackground).toHaveCount(0, { timeout: 15000 });

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(
      mediaSection(page, "Home Page Background").locator(".media-background-preview"),
    ).toHaveCount(0, { timeout: 15000 });

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    await deleteTag(page, tagName);
    const publicCard = await searchLibraryFilename(page, publicName);
    await deleteCard(page, publicCard);

    await page.getByRole("link", { name: "Private", exact: true }).click();
    await expect(page.locator(".media-library-tab[aria-current=page]")).toHaveText("Private");
    await page.waitForLoadState("networkidle");
    const privateCard = await searchLibraryFilename(page, privateName);
    await deleteCard(page, privateCard);
    expect(hydrationWarnings).toEqual([]);
  });
});
