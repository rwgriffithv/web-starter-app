import { afterEach, describe, expect, it } from "vitest";
import { getAppOrigin, parseAppOrigin } from "./app-origin";

afterEach(() => {
  delete process.env.PUBLIC_ORIGIN;
});

describe("parseAppOrigin", () => {
  it("accepts public https origins, loopback http origins, and optional trailing slash", () => {
    expect(parseAppOrigin("https://app.example.com")).toBe("https://app.example.com");
    expect(parseAppOrigin("https://app.example.com/")).toBe("https://app.example.com");
    expect(parseAppOrigin("http://127.0.0.1:3100")).toBe("http://127.0.0.1:3100");
    expect(parseAppOrigin("http://127.0.0.1:3100/")).toBe("http://127.0.0.1:3100");
    expect(parseAppOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
  });

  it("canonicalizes mixed-case hosts and explicit default ports", () => {
    expect(parseAppOrigin("https://Example.COM:443/")).toBe("https://example.com");
    expect(parseAppOrigin("http://Example.COM:80")).toBe("http://example.com");
    expect(parseAppOrigin("https://Example.COM:8443/")).toBe("https://example.com:8443");
    expect(parseAppOrigin("HTTP://LOCALHOST:3000/")).toBe("http://localhost:3000");
  });

  it("rejects missing, empty, whitespace-only, oversized, and malformed values", () => {
    expect(parseAppOrigin("")).toBeNull();
    expect(parseAppOrigin("   ")).toBeNull();
    expect(parseAppOrigin(`https://${"a".repeat(505)}.example.com`)).toBeNull();
    expect(parseAppOrigin("not a url")).toBeNull();
    expect(parseAppOrigin("https://")).toBeNull();
    expect(parseAppOrigin("https:///path")).toBeNull();
  });

  it("rejects paths, queries, fragments, credentials, and non-http schemes", () => {
    expect(parseAppOrigin("https://example.com/path")).toBeNull();
    expect(parseAppOrigin("https://example.com//")).toBeNull();
    expect(parseAppOrigin("https://example.com/.")).toBeNull();
    expect(parseAppOrigin("https://example.com?x=1")).toBeNull();
    expect(parseAppOrigin("https://example.com/?")).toBeNull();
    expect(parseAppOrigin("https://example.com#frag")).toBeNull();
    expect(parseAppOrigin("https://user:pass@example.com")).toBeNull();
    expect(parseAppOrigin("https://user@example.com")).toBeNull();
    expect(parseAppOrigin("ftp://example.com")).toBeNull();
    expect(parseAppOrigin("javascript:alert(1)")).toBeNull();
    expect(parseAppOrigin("http:example.com")).toBeNull();
  });

  it("rejects lists, embedded whitespace, control characters, and backslashes", () => {
    expect(parseAppOrigin("https://a.example.com,https://b.example.com")).toBeNull();
    expect(parseAppOrigin("https://a.example.com https://b.example.com")).toBeNull();
    expect(parseAppOrigin("https://example.com ")).toBeNull();
    expect(parseAppOrigin("https://example.com\n")).toBeNull();
    expect(parseAppOrigin("https://example.com\t")).toBeNull();
    expect(parseAppOrigin("https://example.com\u0000")).toBeNull();
    expect(parseAppOrigin("https://example.com\\evil")).toBeNull();
  });
});

describe("getAppOrigin", () => {
  it("returns null when unset and reads the trimmed environment value", () => {
    expect(getAppOrigin()).toBeNull();
    process.env.PUBLIC_ORIGIN = "https://Example.com:443/";
    expect(getAppOrigin()).toBe("https://example.com");
    process.env.PUBLIC_ORIGIN = "  http://localhost:3000/  ";
    expect(getAppOrigin()).toBe("http://localhost:3000");
    process.env.PUBLIC_ORIGIN = "  ";
    expect(getAppOrigin()).toBeNull();
    process.env.PUBLIC_ORIGIN = "https://example.com/path";
    expect(getAppOrigin()).toBeNull();
  });
});
