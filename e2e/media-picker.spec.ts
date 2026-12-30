import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";
import {
  acquireBackgroundMediaLock,
  assertSharedCapability,
  collectHydrationWarnings,
  collectMediaUrls,
  unsignedPath,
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
  await expect(panel.getByText("Tag ready.")).toBeVisible();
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
  test("picker upload tags only the new library entry, clears on success, and keeps drafts on failure", async ({ page }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    const stamp = Date.now();
    const fileName = `picker-upload-${stamp}.png`;
    const uploadTag = `picker-upload,${stamp};tag`;
    const deferredTag = `picker-deferred-${stamp}`;

    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const homeSection = mediaSection(page, "Home Page Background");
    const homePicker = picker(page, "home");
    const adminPicker = picker(page, "admin");
    await expect(homePicker).toHaveAttribute("data-target", "home");
    await expect(homePicker).toHaveAttribute("data-visibility", "public");
    await expect(homePicker.getByRole("tab", { name: "Upload" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const homeEditor = homePicker.locator(".upload-tag-editor");
    await expect(homeEditor.getByText("Tags for the new library entry")).toBeVisible();
    await expect(homeEditor.getByText("background target stays untagged")).toBeVisible();
    await expect(adminPicker.locator(".upload-tag-editor")).toBeVisible();

    const tagInput = homeEditor.getByLabel("Add tag");
    await tagInput.fill(uploadTag);
    await tagInput.press("Enter");
    await expect(
      homeEditor.getByRole("button", { name: `Remove tag ${uploadTag}` }),
    ).toBeVisible();
    await expect(homeEditor.locator(".media-tag-chip")).toHaveCount(1);

    // Case-variant input reuses the canonical definition and collapses duplicates.
    await tagInput.fill(uploadTag.toUpperCase());
    await tagInput.press("Enter");
    await expect(tagInput).toHaveValue("");
    await expect(homeEditor.locator(".media-tag-chip")).toHaveCount(1);

    // The draft survives Upload/Browse tab switches.
    await homePicker.getByRole("tab", { name: "Browse" }).click();
    await expect(homePicker.locator(".upload-tag-editor")).toHaveCount(0);
    await homePicker.getByRole("tab", { name: "Upload" }).click();
    await expect(
      homeEditor.getByRole("button", { name: `Remove tag ${uploadTag}` }),
    ).toBeVisible();

    // File validation runs before flushing pending tag input, and a failed
    // selection keeps both the chip and the pending input.
    await tagInput.fill(deferredTag);
    await homePicker.locator("input[type=file]").setInputFiles({
      name: `picker-rejected-${stamp}.gif`,
      mimeType: "image/gif",
      buffer: Buffer.from("GIF89a"),
    });
    await expect(homePicker.getByText("GIF is not supported.")).toBeVisible();
    await expect(
      homeEditor.getByRole("button", { name: `Remove tag ${uploadTag}` }),
    ).toBeVisible();
    await expect(tagInput).toHaveValue(deferredTag);

    await homePicker.locator("input[type=file]").setInputFiles({
      name: fileName,
      mimeType: "image/png",
      buffer: await fs.readFile(PICKER_IMAGE),
    });
    await expect(homePicker.getByText("Upload complete.")).toBeVisible({
      timeout: 30000,
    });
    await expect(homeEditor.getByText("No tags")).toBeVisible();
    await expect(homeEditor.locator(".media-tag-chip")).toHaveCount(0);

    const preview = homeSection.locator(".media-background-preview");
    await expect(preview).toBeVisible({ timeout: 15000 });
    await expect(preview.locator("picture img")).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    const card = await searchLibraryFilename(page, fileName);
    const cardTags = card.getByLabel(`Tags for ${fileName}`, { exact: true });
    await expect(cardTags).toContainText(uploadTag);
    await expect(cardTags).toContainText(deferredTag);
    const tagFilter = page.locator(".media-tag-filter");
    for (const tagName of [uploadTag, deferredTag]) {
      await tagFilter.getByLabel("Search filter tags").fill(tagName);
      await tagFilter.getByRole("button", { name: "Search tags" }).click();
      await expect(
        tagFilter.locator(".media-tag-option").filter({ hasText: tagName }),
      ).toContainText("1 namespace-wide reference");
    }

    await deleteCard(page, card);

    // The library reference was removed, but the background target still
    // references the asset.
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    await expect(
      mediaSection(page, "Home Page Background").locator(".media-background-preview"),
    ).toBeVisible();

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove home background" }).click();
    await expect(
      mediaSection(page, "Home Page Background").locator(".media-background-preview"),
    ).toHaveCount(0, { timeout: 15000 });

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    await deleteTag(page, uploadTag);
    await deleteTag(page, deferredTag);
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

    // Selection rewrites only the target reference with tagIds: [], so the
    // namespace-wide tag count remains the single library reference.
    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    const tagFilter = page.locator(".media-tag-filter");
    await tagFilter.getByLabel("Search filter tags").fill(tagName);
    await tagFilter.getByRole("button", { name: "Search tags" }).click();
    await expect(
      tagFilter.locator(".media-tag-option").filter({ hasText: tagName }),
    ).toContainText("1 namespace-wide reference");

    // Admin browse covers both visibilities by default, filters server-side,
    // and delivers a selected public asset through the private capability path.
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const adminSection = mediaSection(page, "Admin Background");
    const adminPicker = picker(page, "admin");
    await expect(adminSection).toContainText(
      /A selected public asset\s+keeps visibility public/,
    );
    await adminPicker.getByRole("tab", { name: "Browse" }).click();
    await expect(adminPicker.locator(".media-picker-hint")).toContainText("public and private");
    const visibilitySelect = adminPicker.getByLabel("Visibility");
    await expect(visibilitySelect).toHaveValue("all");
    const adminSearch = adminPicker.locator(".media-picker-search input[type=search]");
    await adminSearch.fill(publicName);
    const allRequest = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/admin/media/picker" &&
        url.searchParams.get("target") === "admin" &&
        url.searchParams.get("q") === publicName &&
        url.searchParams.get("visibility") === "all"
      );
    });
    await adminPicker.getByRole("button", { name: /^Search$/ }).click();
    await allRequest;
    const publicAdminSelect = adminPicker.getByRole("button", {
      name: `Select ${publicName}`,
    });
    await expect(publicAdminSelect).toBeVisible();
    await expect(adminPicker.locator(".media-picker-item")).toContainText("Public");

    const privateFilterRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/admin/media/picker" &&
        url.searchParams.get("target") === "admin" &&
        url.searchParams.get("q") === publicName &&
        url.searchParams.get("visibility") === "private"
      );
    });
    await visibilitySelect.selectOption("private");
    await privateFilterRequest;
    await expect(adminPicker.getByText("No matches for the active filters.")).toBeVisible();
    await expect(publicAdminSelect).toHaveCount(0);

    const publicFilterRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/admin/media/picker" &&
        url.searchParams.get("target") === "admin" &&
        url.searchParams.get("q") === publicName &&
        url.searchParams.get("visibility") === "public"
      );
    });
    await visibilitySelect.selectOption("public");
    await publicFilterRequest;
    await expect(publicAdminSelect).toBeVisible();
    await publicAdminSelect.click();
    await expect(adminPicker.getByText(`Selected ${publicName}.`)).toBeVisible();
    const adminPreview = adminSection.locator(".media-background-preview");
    await expect(adminPreview).toBeVisible({ timeout: 15000 });
    const publicAdminUrls = await collectMediaUrls(adminPreview);
    const adminCapability = assertSharedCapability(publicAdminUrls, page.url());
    const shellBackground = page.locator(".media-background");
    await expect(shellBackground).toBeVisible({ timeout: 15000 });
    const previewImg = adminPreview.locator("picture img");
    await expect(previewImg).toBeVisible();
    const previewSrc = await previewImg.getAttribute("src");
    await expect(shellBackground.locator("picture img")).toHaveAttribute("src", previewSrc ?? "");
    const shellUrls = await collectMediaUrls(shellBackground);
    expect(assertSharedCapability(shellUrls, page.url())).toBe(adminCapability);
    const unsignedPrivate = await page.request.get(
      unsignedPath(publicAdminUrls[0]!, page.url()),
    );
    expect(unsignedPrivate.status()).toBe(401);
    const publicAssetPath = previewSrc?.match(
      /\/media\/private\/([a-f0-9]{64})\/([^?]+)/,
    );
    expect(publicAssetPath).toBeTruthy();
    const publicAssetResponse = await page.request.get(
      `/media/public/${publicAssetPath![1]}/${publicAssetPath![2]}`,
    );
    expect(publicAssetResponse.status()).toBe(200);

    // Selecting a private library item still works through the same picker.
    const filterPrivateRequest = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === "/api/admin/media/picker" &&
        url.searchParams.get("target") === "admin" &&
        url.searchParams.get("q") === publicName &&
        url.searchParams.get("visibility") === "private"
      );
    });
    await visibilitySelect.selectOption("private");
    await filterPrivateRequest;
    await adminSearch.fill(privateName);
    const privateSearchResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/admin/media/picker" &&
        url.searchParams.get("target") === "admin" &&
        url.searchParams.get("q") === privateName &&
        url.searchParams.get("visibility") === "private"
      );
    });
    await adminPicker.getByRole("button", { name: /^Search$/ }).click();
    await privateSearchResponse;
    const privateSelect = adminPicker.getByRole("button", {
      name: `Select ${privateName}`,
    });
    await expect(privateSelect).toBeVisible();
    await privateSelect.click();
    await expect(adminPicker.getByText(`Selected ${privateName}.`)).toBeVisible();
    await expect(adminPreview).toBeVisible({ timeout: 15000 });
    assertSharedCapability(await collectMediaUrls(adminPreview), page.url());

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

    // A deleted tag no longer appears in the background picker browse filter.
    await page.goto("/admin/media");
    await page.waitForLoadState("networkidle");
    const pickerHome = picker(page, "home");
    await pickerHome.getByRole("tab", { name: "Browse" }).click();
    await pickerHome.getByLabel("Search tags to filter browse").fill(tagName);
    await pickerHome.getByRole("button", { name: "Search tags" }).click();
    await expect(
      pickerHome.locator(".media-tag-option").filter({ hasText: tagName }),
    ).toHaveCount(0);

    await page.goto("/admin/media/library?visibility=public");
    await page.waitForLoadState("networkidle");
    const publicCard = await searchLibraryFilename(page, publicName);
    await deleteCard(page, publicCard);

    await page.getByRole("link", { name: "Private", exact: true }).click();
    await expect(page.locator(".media-library-tab[aria-current=page]")).toHaveText("Private");
    await page.waitForLoadState("networkidle");
    const privateCard = await searchLibraryFilename(page, privateName);
    await deleteCard(page, privateCard);
    expect(hydrationWarnings).toEqual([]);
  });

  test("picker uses the server upload timeout and reports expiry", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await login(page);

    let releaseUpload!: () => void;
    const uploadHeld = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadHandlerDone!: () => void;
    const uploadHandlerFinished = new Promise<void>((resolve) => {
      uploadHandlerDone = resolve;
    });

    await page.route(/\/api\/admin\/media$/, async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const payload = (await response.json()) as {
        data: { uploadTimeoutMs: number };
      };
      payload.data.uploadTimeoutMs = 100;
      await route.fulfill({ response, json: payload });
    });
    await page.route(/\/api\/admin\/media\/upload\?/, async (route) => {
      await uploadHeld;
      try {
        await route.abort();
      } catch {
        // The browser XHR timeout may already have cancelled the request.
      } finally {
        uploadHandlerDone();
      }
    });

    try {
      await page.goto("/admin/media");
      await page.waitForLoadState("networkidle");
      const homePicker = picker(page, "home");
      await expect(homePicker.locator(".media-picker-upload-limit")).toContainText(
        "server-enforced limit of 100 ms",
      );

      await homePicker.locator("input[type=file]").setInputFiles({
        name: "timeout.png",
        mimeType: "image/png",
        buffer: await fs.readFile(PICKER_IMAGE),
      });
      await expect(
        homePicker.getByText(
          "Upload exceeded the server-enforced limit of 100 ms.",
        ),
      ).toBeVisible();
      await expect(homePicker.getByText("Upload complete.")).toHaveCount(0);
    } finally {
      releaseUpload();
      await uploadHandlerFinished;
      await page.unroute(/\/api\/admin\/media$/);
      await page.unroute(/\/api\/admin\/media\/upload\?/);
    }
  });
});
