import { expect, type Locator } from "@playwright/test";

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
