import { describe, expect, it } from "vitest";
import { clampPage, offsetForPage, pageCount, parsePageParam } from "./pagination";

describe("parsePageParam", () => {
  it("parses valid pages and defaults anything else to 1", () => {
    expect(parsePageParam("1")).toBe(1);
    expect(parsePageParam("3")).toBe(3);
    expect(parsePageParam(undefined)).toBe(1);
    expect(parsePageParam("")).toBe(1);
    expect(parsePageParam("0")).toBe(1);
    expect(parsePageParam("-2")).toBe(1);
    expect(parsePageParam("1.5")).toBe(1);
    expect(parsePageParam("abc")).toBe(1);
    expect(parsePageParam(["4", "9"])).toBe(4);
  });
});

describe("pageCount / clampPage / offsetForPage", () => {
  it("computes pages with a minimum of 1", () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(20)).toBe(1);
    expect(pageCount(21)).toBe(2);
    expect(pageCount(41)).toBe(3);
  });

  it("clamps out-of-range pages to the last page", () => {
    expect(clampPage(99, 41)).toBe(3);
    expect(clampPage(2, 41)).toBe(2);
    expect(clampPage(5, 0)).toBe(1);
  });

  it("offsets by page size", () => {
    expect(offsetForPage(1)).toBe(0);
    expect(offsetForPage(3)).toBe(40);
  });
});
