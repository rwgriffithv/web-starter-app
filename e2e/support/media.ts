import fs from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Collect every media URL rendered inside a scope from img/source/video
 * attributes (including srcset candidates and native video posters).
 */
export async function collectMediaUrls(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const urls: string[] = [];
    const addSrcSet = (value: string | null): void => {
      if (!value) return;
      for (const candidate of value.split(",")) {
        const url = candidate.trim().split(/\s+/)[0];
        if (url) urls.push(url);
      }
    };
    for (const element of root.querySelectorAll("img, source, video")) {
      if (element.tagName === "IMG") {
        const src = element.getAttribute("src");
        if (src) urls.push(src);
        addSrcSet(element.getAttribute("srcset"));
      } else if (element.tagName === "SOURCE") {
        const src = element.getAttribute("src");
        if (src) urls.push(src);
        addSrcSet(element.getAttribute("srcset"));
      } else if (element.tagName === "VIDEO") {
        const poster = element.getAttribute("poster");
        if (poster) urls.push(poster);
      }
    }
    return [...new Set(urls)];
  });
}

/**
 * Assert every collected URL is a capability-gated private media URL sharing
 * exactly one capability token, and return that token.
 */
export function assertSharedCapability(urls: string[], baseUrl: string): string {
  expect(urls.length).toBeGreaterThan(0);
  const tokens = new Set<string>();
  for (const url of urls) {
    const parsed = new URL(url, baseUrl);
    expect(parsed.pathname, `expected a private media URL: ${url}`).toMatch(
      /^\/media\/private\/[a-f0-9]{64}\//,
    );
    const cap = parsed.searchParams.get("cap");
    expect(cap, `missing capability on ${url}`).toBeTruthy();
    if (cap) tokens.add(cap);
  }
  expect(tokens.size, "all media URLs in one scope share one capability").toBe(1);
  return [...tokens][0]!;
}

/** Strip query parameters so a private derivative can be fetched unsigned. */
export function unsignedPath(url: string, baseUrl: string): string {
  return new URL(url, baseUrl).pathname;
}

/** First URL in a srcset attribute value. */
export function firstSrcSetUrl(srcSet: string | null): string {
  const first = (srcSet ?? "").split(",")[0]?.trim().split(/\s+/)[0] ?? "";
  expect(first).not.toBe("");
  return first;
}


/** Collect console/page errors that indicate a client mount or hydration mismatch. */
export function collectHydrationWarnings(page: Page): string[] {
  const warnings: string[] = [];
  const consider = (text: string): void => {
    if (/hydrat/i.test(text)) warnings.push(text);
  };
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      consider(message.text());
    }
  });
  page.on("pageerror", (error) => consider(error.message));
  return warnings;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Serialize E2E specs that mutate the singleton home/admin background
 * references. Playwright runs spec files in parallel workers, so a small
 * process-aware lock file keeps background flows deterministic across files.
 */
export async function acquireBackgroundMediaLock(
  timeoutMs = 180_000,
): Promise<() => void> {
  const lockPath = path.resolve(".cache/e2e/media-backgrounds.lock");
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          if (fs.readFileSync(lockPath, "utf8").trim() === String(process.pid)) {
            fs.rmSync(lockPath, { force: true });
          }
        } catch {
          // The lock may already be gone.
        }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      let pid = 0;
      try {
        pid = Number(fs.readFileSync(lockPath, "utf8").trim());
      } catch {
        pid = 0;
      }
      if (!Number.isInteger(pid) || pid <= 0 || !processAlive(pid)) {
        fs.rmSync(lockPath, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`timed out waiting for ${lockPath} (pid ${pid})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}
