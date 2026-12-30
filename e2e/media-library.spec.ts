import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { mediaAdminCredentials } from "./credentials";
import {
  assertSharedCapability,
  collectHydrationWarnings,
  collectMediaUrls,
  unsignedPath,
} from "./support/media";

// Requires auth and media: `npm run dev` (or the deployed stack) and a seeded
// admin. This test exercises media upload/finalize, manifest reads, and
// capability-scoped delivery for images, video, and audio.
//
// Fixtures are tiny generated files in test-assets/:
//   sample-video.mp4         160x90, 0.6 s H.264/AAC (fast transcode)
//   sample-video-pending.mp4 1920x1080, 20 s solid H.264/AAC (~4 s AV1 encode,
//                            enough to observe pending -> ready refresh)
//   sample-audio.wav         0.5 s 8 kHz mono PCM
const { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } = mediaAdminCredentials();
const LIBRARY_IMAGE = path.resolve("test-assets/home-background.png");
const LIBRARY_VIDEO = path.resolve("test-assets/sample-video-pending.mp4");
const LIBRARY_AUDIO = path.resolve("test-assets/sample-audio.wav");

async function login(page: Page): Promise<void> {
  await page.goto("/login");
  await page.fill("input[name=username]", ADMIN_USERNAME);
  await page.fill("input[name=password]", ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).toHaveURL(/\/admin/);
}

async function uploadToLibrary(
  page: Page,
  name: string,
  mimeType: string,
  filePath: string,
  visibility: "public" | "private" = "private",
) {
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
    mimeType,
    buffer: await fs.readFile(filePath),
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

async function renameTag(page: Page, oldName: string, newName: string): Promise<void> {
  const panel = page.locator(".media-tag-panel");
  await panel.getByLabel(`Rename tag ${oldName}`).fill(newName);
  await panel.getByRole("button", { name: `Save rename for ${oldName}` }).click();
  await expect(panel.getByText("Tag renamed.")).toBeVisible();
  await expect(panel.getByLabel(`Rename tag ${newName}`)).toBeVisible();
}

async function deleteTag(page: Page, name: string): Promise<void> {
  const panel = page.locator(".media-tag-panel");
  page.once("dialog", (dialog) => dialog.accept());
  await panel.getByRole("button", { name: `Delete tag ${name}` }).click();
  await expect(panel.getByText("Tag deleted.")).toBeVisible();
  await expect(panel.getByLabel(`Rename tag ${name}`)).toHaveCount(0);
}

async function deleteTagBySearch(page: Page, name: string): Promise<void> {
  const panel = page.locator(".media-tag-panel");
  await panel.getByLabel("Search tags").fill(name);
  await panel.getByRole("button", { name: /^Search$/ }).click();
  await expect(panel.getByLabel(`Rename tag ${name}`)).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await panel.getByRole("button", { name: `Delete tag ${name}` }).click();
  await expect(panel.getByLabel(`Rename tag ${name}`)).toHaveCount(0);
}

async function deleteCard(page: Page, card: ReturnType<Page["locator"]>): Promise<void> {
  page.once("dialog", (dialog) => dialog.accept());
  await card.getByRole("button", { name: "Delete" }).click();
  await expect(card).toHaveCount(0, { timeout: 15000 });
}

test.describe.configure({ mode: "serial" });

test.describe("media library", () => {
  test("admin uploads an image and reads a manifest-driven responsive picture with one namespace capability", async ({ page }) => {
    await login(page);
    const name = `library-${Date.now()}.png`;
    const { link, card } = await uploadToLibrary(page, name, "image/png", LIBRARY_IMAGE);

    const sources = card.locator("picture source");
    await expect(sources).toHaveCount(2);
    expect(
      await sources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["image/avif", "image/webp"]);
    const pictureImg = card.locator("picture img");
    await expect(pictureImg).toHaveAttribute(
      "src",
      /\/media\/private\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg\?cap=/,
    );
    const cardSrcSet = await pictureImg.getAttribute("srcset");
    expect(cardSrcSet).toMatch(/\d+w/);
    expect(await pictureImg.getAttribute("sizes")).toBeTruthy();
    expect(
      await card.locator(".media-library-preview").evaluate((element) =>
        getComputedStyle(element).backgroundImage,
      ),
    ).toBe("none");
    await expect(card.locator(".media-library-picture img")).toHaveCSS("object-fit", "cover");
    assertSharedCapability(
      await collectMediaUrls(page.locator(".media-library-grid")),
      page.url(),
    );

    await link.click();
    await expect(page).toHaveURL(/\/admin\/media\/asset\/[a-f0-9]{64}$/);
    const detail = page.locator(".media-detail-picture");
    await expect(detail.locator("source")).toHaveCount(2);
    expect(
      await detail.locator("source").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["image/avif", "image/webp"]);
    const detailImg = detail.locator("img");
    await expect(detailImg).toHaveAttribute("src", /\/media\/private\/.*\.jpg\?cap=/);
    expect(Number(await detailImg.getAttribute("width"))).toBeGreaterThan(0);
    expect(Number(await detailImg.getAttribute("height"))).toBeGreaterThan(0);
    await expect(page.getByRole("heading", { name: "Image plan" })).toBeVisible();
    const detailUrls = await collectMediaUrls(page.locator(".admin-main"));
    assertSharedCapability(detailUrls, page.url());
    const fallbackUrl = await detailImg.getAttribute("src");
    expect(fallbackUrl).toBeTruthy();
    const direct = await page.request.get(new URL(fallbackUrl!, page.url()).toString());
    expect(direct.status()).toBe(200);
    expect(direct.headers()["content-type"]).toContain("image/jpeg");
    const unsigned = await page.request.get(unsignedPath(fallbackUrl!, page.url()));
    expect(unsigned.status()).toBe(401);
  });

  test("admin uploads a video, observes pending refresh, and gets AV1 WebM then H.264 MP4 with a poster chain", async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const name = `library-video-${Date.now()}.mp4`;
    const { link, card } = await uploadToLibrary(page, name, "video/mp4", LIBRARY_VIDEO);

    // While AV1 encodes, the card is pending (processing or optimizing) and
    // status polling updates it until both sources are ready, reusing the
    // page's existing capability URLs. The title-row badge owns the state; the
    // preview does not duplicate it.
    await expect(card.locator(".badge")).toBeVisible({ timeout: 10000 });
    await expect(card.locator(".media-status")).toHaveCount(0);
    await expect(card.locator(".media-library-preview .media-video")).toBeVisible();
    const pendingCapability = assertSharedCapability(
      await collectMediaUrls(card),
      page.url(),
    );

    const video = card.locator("video");
    await expect(video).toBeVisible({ timeout: 60000 });
    const sources = video.locator("source");
    await expect(sources).toHaveCount(2, { timeout: 60000 });
    await expect(card.locator(".badge")).toHaveCount(0, { timeout: 15000 });
    await expect(card.locator(".media-status")).toHaveCount(0);

    expect(
      await sources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["video/webm", "video/mp4"]);
    const srcs = await sources.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("src") ?? ""),
    );
    expect(srcs[0]).toMatch(/\/media\/private\/[a-f0-9]{64}\/av1\.webm\?cap=/);
    expect(srcs[1]).toMatch(/\/media\/private\/[a-f0-9]{64}\/h264\.mp4\?cap=/);
    expect(srcs.every((src) => !src.includes("original."))).toBe(true);
    await expect(video).toHaveAttribute(
      "poster",
      /\/media\/private\/[a-f0-9]{64}\/poster\.jpg\?cap=/,
    );
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.canPlayType("video/webm")),
    ).not.toBe("");

    const overlay = card.locator(".media-video-poster");
    await expect(overlay.locator("picture source")).toHaveCount(2);
    expect(
      await overlay.locator("picture source").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["image/avif", "image/webp"]);
    await expect(overlay.locator("img")).toHaveAttribute(
      "src",
      /\/media\/private\/[a-f0-9]{64}\/poster\.jpg\?cap=/,
    );
    expect(
      assertSharedCapability(
        await collectMediaUrls(page.locator(".media-library-grid")),
        page.url(),
      ),
    ).toBe(pendingCapability);

    await link.click();
    await expect(page).toHaveURL(/\/admin\/media\/asset\/[a-f0-9]{64}$/);
    const detailVideo = page.locator(".media-detail-video video");
    await expect(detailVideo.locator("source")).toHaveCount(2);
    expect(
      await detailVideo.locator("source").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["video/webm", "video/mp4"]);
    await expect(page.getByRole("heading", { name: "Video derivatives" })).toBeVisible();
    const detailText = await page.locator(".admin-main").innerText();
    expect(detailText).toContain("av1 (video/webm) · ready");
    expect(detailText).toContain("h264 (video/mp4) · ready");
    const detailUrls = await collectMediaUrls(page.locator(".admin-main"));
    assertSharedCapability(detailUrls, page.url());
    const videoUrl = detailUrls.find((url) => url.includes("/av1.webm?cap="));
    expect(videoUrl).toBeTruthy();
    const unsigned = await page.request.get(unsignedPath(videoUrl!, page.url()));
    expect(unsigned.status()).toBe(401);
  });

  test("admin uploads audio and gets Opus Ogg then AAC M4A sources with status handling", async ({ page }) => {
    await login(page);
    const name = `library-audio-${Date.now()}.wav`;
    const { link, card } = await uploadToLibrary(page, name, "audio/wav", LIBRARY_AUDIO);

    const audio = card.locator("audio");
    await expect(audio).toBeVisible({ timeout: 60000 });
    const sources = audio.locator("source");
    await expect(sources).toHaveCount(2, { timeout: 60000 });
    await expect(card.locator(".badge")).toHaveCount(0, { timeout: 15000 });
    await expect(card.locator(".media-status")).toHaveCount(0);

    expect(
      await sources.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["audio/ogg", "audio/mp4"]);
    const srcs = await sources.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("src") ?? ""),
    );
    expect(srcs[0]).toMatch(/\/media\/private\/[a-f0-9]{64}\/opus\.opus\?cap=/);
    expect(srcs[1]).toMatch(/\/media\/private\/[a-f0-9]{64}\/aac\.m4a\?cap=/);
    expect(srcs.every((src) => !src.includes(".webm"))).toBe(true);
    expect(await audio.getAttribute("controls")).not.toBeNull();
    expect(
      await audio.evaluate((element: HTMLAudioElement) => element.canPlayType("audio/ogg")),
    ).not.toBe("");
    assertSharedCapability(
      await collectMediaUrls(page.locator(".media-library-grid")),
      page.url(),
    );

    await link.click();
    await expect(page).toHaveURL(/\/admin\/media\/asset\/[a-f0-9]{64}$/);
    const detailAudio = page.locator(".media-detail-audio audio");
    await expect(detailAudio.locator("source")).toHaveCount(2);
    expect(
      await detailAudio.locator("source").evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("type")),
      ),
    ).toEqual(["audio/ogg", "audio/mp4"]);
    await expect(page.getByRole("heading", { name: "Audio derivatives" })).toBeVisible();
    const detailText = await page.locator(".admin-main").innerText();
    expect(detailText).toContain("opus (audio/ogg) · ready");
    expect(detailText).toContain("aac (audio/mp4) · ready");
    const detailUrls = await collectMediaUrls(page.locator(".admin-main"));
    assertSharedCapability(detailUrls, page.url());
    const audioUrl = detailUrls.find((url) => url.includes("/aac.m4a?cap="));
    expect(audioUrl).toBeTruthy();
    const unsigned = await page.request.get(unsignedPath(audioUrl!, page.url()));
    expect(unsigned.status()).toBe(401);
  });

  test("admin uploads two images together and deletes one library item", async ({ page }) => {
    test.setTimeout(60_000);
    await login(page);
    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");
    const stamp = Date.now();
    const firstName = `library-multi-a-${stamp}.png`;
    const secondName = `library-multi-b-${stamp}.png`;
    const bytes = await fs.readFile(LIBRARY_IMAGE);
    await page.locator("input[type=file]").setInputFiles([
      { name: firstName, mimeType: "image/png", buffer: bytes },
      { name: secondName, mimeType: "image/png", buffer: bytes },
    ]);

    const firstLink = page.getByRole("link", { name: firstName, exact: true });
    const secondLink = page.getByRole("link", { name: secondName, exact: true });
    await expect(firstLink).toBeVisible({ timeout: 30000 });
    await expect(secondLink).toBeVisible({ timeout: 30000 });
    assertSharedCapability(
      await collectMediaUrls(page.locator(".media-library-grid")),
      page.url(),
    );
    const detailHref = await firstLink.getAttribute("href");
    expect(detailHref).toMatch(/^\/admin\/media\/asset\/[a-f0-9]{64}$/);

    const firstCard = page.locator(".media-library-card").filter({ has: firstLink });
    page.once("dialog", (dialog) => dialog.dismiss());
    await firstCard.getByRole("button", { name: "Delete" }).click();
    await expect(firstLink).toBeVisible();
    await expect(firstCard.getByRole("button", { name: "Delete" })).toBeEnabled();

    page.once("dialog", (dialog) => dialog.accept());
    await firstCard.getByRole("button", { name: "Delete" }).click();
    await expect(firstLink).toHaveCount(0, { timeout: 15000 });
    await expect(secondLink).toBeVisible();
    assertSharedCapability(
      await collectMediaUrls(page.locator(".media-library-grid")),
      page.url(),
    );
    const secondCard = page.locator(".media-library-card").filter({ has: secondLink });
    const secondImageSrc = await secondCard.locator("picture img").getAttribute("src");
    expect(secondImageSrc).toBeTruthy();
    const imageResponse = await page.request.get(new URL(secondImageSrc!, page.url()).toString());
    expect(imageResponse.status()).toBe(200);

    await page.goto(detailHref!);
    await expect(page.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(page.getByText("Page not found.")).toBeVisible();
  });

  test("public and private tabs isolate uploads/delivery and support search, tags, and deletion", async ({ page }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    const stamp = Date.now();
    const publicName = `library-public-${stamp}.png`;
    const privateName = `library-private-${stamp}.png`;
    const tagName = `e2e-public,tag;${stamp}`;
    const renamedTag = `${tagName}-renamed,too;ok`;
    const commaTag = `e2e,comma-tag-${stamp}`;
    const semiTag = `e2e;semi-tag-${stamp}`;

    const originalPrivate = await uploadToLibrary(
      page,
      privateName,
      "image/png",
      LIBRARY_IMAGE,
      "private",
    );
    const { link: publicLink, card: publicCard } = await uploadToLibrary(
      page,
      publicName,
      "image/png",
      LIBRARY_IMAGE,
      "public",
    );

    await expect(page.locator(".media-library-context")).toContainText(
      "Active tab: Public library",
    );
    await expect(publicCard.locator(".media-visibility-label")).toHaveText("Public");
    await expect(publicCard.locator("picture img")).toHaveAttribute(
      "src",
      /\/media\/public\/[a-f0-9]{64}\/[A-Za-z0-9._-]+\.jpg$/,
    );
    const publicUrls = await collectMediaUrls(publicCard);
    expect(publicUrls.length).toBeGreaterThan(0);
    for (const url of publicUrls) {
      const parsed = new URL(url, page.url());
      expect(parsed.pathname).toMatch(/^\/media\/public\/[a-f0-9]{64}\//);
      expect(parsed.searchParams.get("cap")).toBeNull();
    }
    expect(await publicCard.innerHTML()).not.toContain("cap=");

    const detailHref = await publicLink.getAttribute("href");
    const assetId = detailHref?.split("/").pop() ?? "";
    expect(assetId).toMatch(/^[a-f0-9]{64}$/);
    const mismatch = await page.request.post("/api/admin/media/finalize", {
      data: { assetId, target: "library", visibility: "private" },
    });
    expect(mismatch.status()).toBe(422);
    expect(await mismatch.json()).toEqual({ error: "invalid_asset" });
    const idempotent = await page.request.post("/api/admin/media/finalize", {
      data: { assetId, target: "library", visibility: "public" },
    });
    expect(idempotent.status()).toBe(200);
    expect(await idempotent.json()).toEqual({
      success: true,
      key: `library:${assetId}`,
    });

    const panel = page.locator(".media-tag-panel");
    await createTag(page, tagName);
    await expect(
      panel.locator(".media-tag-row", { hasText: tagName }),
    ).toContainText("0 namespace-wide references");
    const duplicateCreate = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/admin/media/library/tags") &&
        response.request().method() === "POST",
    );
    await panel.getByLabel("New tag name").fill(tagName);
    await panel.getByRole("button", { name: "Create tag" }).click();
    expect((await duplicateCreate).status()).toBe(200);
    await expect(panel.getByText("Tag ready.")).toBeVisible();
    await expect(panel.getByLabel(`Rename tag ${tagName}`)).toBeVisible();
    await renameTag(page, tagName, renamedTag);
    await expect(panel).toContainText(renamedTag);

    const editTagsButton = publicCard.getByRole("button", {
      name: `Edit tags for ${publicName}`,
    });
    const cancelTag = `e2e-cancel-tag-${stamp}`;
    await editTagsButton.click();
    const cancelDraft = publicCard.getByRole("group", {
      name: `Choose tags for ${publicName}`,
    });
    const cancelInput = cancelDraft.getByLabel("Add tag");
    await cancelInput.fill(cancelTag);
    await cancelInput.press("Enter");
    await expect(
      cancelDraft.getByRole("button", { name: `Remove tag ${cancelTag}` }),
    ).toBeVisible();
    await cancelDraft.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editTagsButton).toHaveAttribute("aria-expanded", "false");
    await expect(publicCard.locator(".media-tag-assignment")).toContainText("No tags");
    await panel.getByLabel("Search tags").fill(cancelTag);
    await panel.getByRole("button", { name: /^Search$/ }).click();
    await expect(panel.getByLabel(`Rename tag ${cancelTag}`)).toBeVisible();
    await deleteTagBySearch(page, cancelTag);
    await expect(panel.getByLabel(`Rename tag ${renamedTag}`)).toBeVisible();

    await editTagsButton.click();
    const assignment = publicCard.getByRole("group", {
      name: `Choose tags for ${publicName}`,
    });
    const tagInput = assignment.getByLabel("Add tag");
    for (const newTag of [commaTag, semiTag, renamedTag]) {
      await tagInput.fill(newTag);
      await tagInput.press("Enter");
      await expect(assignment.getByRole("button", { name: `Remove tag ${newTag}` })).toBeVisible();
    }
    await expect(assignment.locator(".media-tag-assigned > li")).toHaveCount(3);
    await assignment.getByRole("button", { name: "Save tags" }).click();
    await expect(editTagsButton).toHaveAttribute("aria-expanded", "false");
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      commaTag,
    );
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      semiTag,
    );
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      renamedTag,
    );
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toBeVisible();

    const tagFilter = page.locator(".media-tag-filter");
    for (const activeTagName of [commaTag, semiTag, renamedTag]) {
      await tagFilter.getByLabel("Search filter tags").fill(activeTagName);
      await tagFilter.getByRole("button", { name: "Search tags" }).click();
      await expect(
        tagFilter.locator(".media-tag-option").filter({ hasText: activeTagName }),
      ).toContainText("1 namespace-wide reference");
    }

    await editTagsButton.click();
    const removeDraft = publicCard.getByRole("group", {
      name: `Choose tags for ${publicName}`,
    });
    await removeDraft.getByRole("button", { name: `Remove tag ${semiTag}` }).click();
    await removeDraft.getByRole("button", { name: "Save tags" }).click();
    await expect(editTagsButton).toHaveAttribute("aria-expanded", "false");
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).not.toContainText(
      semiTag,
    );
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      commaTag,
    );
    await expect(publicCard.getByLabel(`Tags for ${publicName}`, { exact: true })).toContainText(
      renamedTag,
    );
    await tagFilter.getByLabel("Search filter tags").fill(semiTag);
    await tagFilter.getByRole("button", { name: "Search tags" }).click();
    await expect(
      tagFilter.locator(".media-tag-option").filter({ hasText: semiTag }),
    ).toContainText("0 namespace-wide references");

    for (const activeTagName of [commaTag, renamedTag]) {
      await tagFilter.getByLabel("Search filter tags").fill(activeTagName);
      await tagFilter.getByRole("button", { name: "Search tags" }).click();
      await expect(
        tagFilter.locator(".media-tag-option").filter({ hasText: activeTagName }),
      ).toContainText("1 namespace-wide reference");
    }
    const filterOption = tagFilter
      .locator(".media-tag-option")
      .filter({ hasText: renamedTag });
    await expect(filterOption).toContainText("1 namespace-wide reference");
    await filterOption.click();
    await expect(page).toHaveURL(/[?&]tag=[a-f0-9]{64}/);
    await expect(page.locator(".media-library-active-tag")).toContainText(renamedTag);
    await expect(publicLink).toBeVisible();

    const filters = page.locator(".media-library-filters");
    await filters.getByLabel("Search filename").fill(publicName);
    await filters.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(new RegExp(`q=${publicName.replace(/\./g, "\\.")}`));
    await expect(publicLink).toBeVisible();

    // Switching tabs preserves filters and resets pagination; the active
    // filters match nothing in Private, while clearing filters shows the
    // private entry and never the public entry.
    await page.getByRole("link", { name: "Private", exact: true }).click();
    await expect(page).toHaveURL(/[?&]q=library-public-/);
    await expect(page).toHaveURL(/[?&]tag=[a-f0-9]{64}/);
    await expect(page.locator(".media-library-tab[aria-current=page]")).toHaveText(
      "Private",
    );
    await expect(page.getByText("No matches for the active filters in the Private library.")).toBeVisible();
    await expect(publicLink).toHaveCount(0);
    await filters.getByRole("link", { name: "Clear filters" }).click();
    await expect(page).not.toHaveURL(/[?&](q|tag|offset)=/);
    await expect(page.locator(".media-library-tab[aria-current=page]")).toHaveText(
      "Private",
    );
    await expect(originalPrivate.link).toBeVisible();
    await expect(publicLink).toHaveCount(0);

    await filters.getByLabel("Search filename").fill(privateName);
    await filters.getByRole("button", { name: "Search" }).click();
    await expect(originalPrivate.link).toBeVisible();
    await expect(publicLink).toHaveCount(0);
    await page.getByRole("link", { name: "Public", exact: true }).click();
    await expect(page).toHaveURL(/visibility=public/);
    await expect(page).toHaveURL(/[?&]q=library-private-/);
    await expect(
      page.getByText("No matches for the active filters in the Public library."),
    ).toBeVisible();
    await expect(originalPrivate.link).toHaveCount(0);
    await filters.getByRole("link", { name: "Clear filters" }).click();
    await expect(publicLink).toBeVisible();

    await publicCard
      .getByRole("button", { name: `Edit tags for ${publicName}` })
      .click();
    const cleanupDraft = publicCard.getByRole("group", {
      name: `Choose tags for ${publicName}`,
    });
    await cleanupDraft.getByRole("button", { name: `Remove tag ${commaTag}` }).click();
    await cleanupDraft.getByRole("button", { name: "Save tags" }).click();
    await expect(
      publicCard.getByRole("button", { name: `Edit tags for ${publicName}` }),
    ).toHaveAttribute("aria-expanded", "false");

    await deleteTag(page, renamedTag);
    await expect(publicCard.locator(".media-tag-assignment")).toContainText("No tags");
    await deleteTagBySearch(page, commaTag);
    await deleteTagBySearch(page, semiTag);
    await expect(publicLink).toBeVisible();
    await deleteCard(page, publicCard);
    await page.getByRole("link", { name: "Private", exact: true }).click();
    await expect(originalPrivate.link).toBeVisible();
    await deleteCard(page, originalPrivate.card);
    expect(hydrationWarnings).toEqual([]);
  });

  test("library upload tags apply to accepted files, clear on success, and stay after rejected selections", async ({ page }) => {
    test.setTimeout(120_000);
    const hydrationWarnings = collectHydrationWarnings(page);
    await login(page);
    const stamp = Date.now();
    const uploadTag = `upload,${stamp};tag`;
    const reusedTag = `upload-reuse-${stamp}`;
    const notCreatedTag = `upload-not-created-${stamp}`;
    const fileName = `library-upload-tagged-${stamp}.png`;
    const rejectedName = `library-upload-rejected-${stamp}.txt`;

    await page.goto("/admin/media/library");
    await page.waitForLoadState("networkidle");
    await createTag(page, reusedTag);

    const editor = page.locator(".media-library-upload .upload-tag-editor");
    await expect(editor).toBeVisible();
    const editorInput = editor.getByLabel("Add tag");
    await editorInput.fill(reusedTag);
    await editorInput.press("Enter");
    await expect(
      editor.getByRole("button", { name: `Remove tag ${reusedTag}` }),
    ).toBeVisible();

    await editorInput.fill(uploadTag);
    await editorInput.press("Enter");
    await expect(
      editor.getByRole("button", { name: `Remove tag ${uploadTag}` }),
    ).toBeVisible();
    await expect(
      editor.locator(".media-tag-chip-name").filter({ hasText: uploadTag }),
    ).toHaveText(uploadTag);

    // Rejected-only selection creates no tag and keeps chips and pending input.
    await editorInput.fill(notCreatedTag);
    await page.locator(".media-library-upload input[type=file]").setInputFiles({
      name: rejectedName,
      mimeType: "text/plain",
      buffer: Buffer.from("not media"),
    });
    await expect(
      page.locator(".library-uploader-row").filter({ hasText: rejectedName }),
    ).toContainText("Only images, videos, and audio files can be added to the library.");
    await expect(
      editor.getByRole("button", { name: `Remove tag ${reusedTag}` }),
    ).toBeVisible();
    await expect(
      editor.getByRole("button", { name: `Remove tag ${uploadTag}` }),
    ).toBeVisible();
    await expect(editorInput).toHaveValue(notCreatedTag);
    const tagListResponse = await page.request.get(
      `/api/admin/media/library/tags?q=${encodeURIComponent(notCreatedTag)}`,
    );
    expect(tagListResponse.ok()).toBeTruthy();
    expect((await tagListResponse.json()).data.total).toBe(0);

    await editorInput.fill("");
    await page.locator(".media-library-upload input[type=file]").setInputFiles({
      name: fileName,
      mimeType: "image/png",
      buffer: await fs.readFile(LIBRARY_IMAGE),
    });
    const link = page.getByRole("link", { name: fileName, exact: true });
    await expect(link).toBeVisible({ timeout: 30000 });
    await expect(editor.getByText("No tags")).toBeVisible();
    await expect(editor.locator(".media-tag-chip")).toHaveCount(0);
    const card = page.locator(".media-library-card").filter({ has: link });
    const cardTags = card.getByLabel(`Tags for ${fileName}`, { exact: true });
    await expect(cardTags).toContainText(reusedTag);
    await expect(cardTags).toContainText(uploadTag);

    const tagFilter = page.locator(".media-tag-filter");
    for (const tagName of [reusedTag, uploadTag]) {
      await tagFilter.getByLabel("Search filter tags").fill(tagName);
      await tagFilter.getByRole("button", { name: "Search tags" }).click();
      await expect(
        tagFilter.locator(".media-tag-option").filter({ hasText: tagName }),
      ).toContainText("1 namespace-wide reference");
    }

    // Created definitions remain after the card is removed.
    await deleteCard(page, card);
    await deleteTagBySearch(page, uploadTag);
    await deleteTagBySearch(page, reusedTag);
    const panel = page.locator(".media-tag-panel");
    if (await panel.getByRole("button", { name: "Clear search" }).isVisible()) {
      await panel.getByRole("button", { name: "Clear search" }).click();
    }
    expect(hydrationWarnings).toEqual([]);
  });
});
