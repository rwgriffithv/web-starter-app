import { describe, expect, it } from "vitest";
import {
  libraryClearFiltersHref,
  libraryClearTagHref,
  libraryHref,
  libraryPageHref,
  libraryTabHref,
  parseLibraryUrlState,
} from "./params";

const TAG = "a".repeat(64);

describe("library URL state", () => {
  it("defaults to the Private tab and bounded empty filters", () => {
    expect(parseLibraryUrlState({})).toEqual({
      visibility: "private",
      q: "",
      tag: "",
      offset: 0,
    });
    expect(parseLibraryUrlState({ visibility: "other" }).visibility).toBe("private");
    expect(parseLibraryUrlState({ visibility: "public" }).visibility).toBe("public");
  });

  it("drops overlong queries, preserves malformed tag ids, and bounds offsets", () => {
    expect(parseLibraryUrlState({ q: "x".repeat(129) }).q).toBe("");
    expect(parseLibraryUrlState({ q: "x".repeat(128) }).q).toBe("x".repeat(128));
    expect(parseLibraryUrlState({ tag: "not-a-tag" }).tag).toBe("not-a-tag");
    expect(parseLibraryUrlState({ tag: "x".repeat(200) }).tag).toHaveLength(128);
    expect(parseLibraryUrlState({ offset: "42" }).offset).toBe(42);
    expect(parseLibraryUrlState({ offset: "-1" }).offset).toBe(0);
    expect(parseLibraryUrlState({ offset: "abc" }).offset).toBe(0);
    expect(parseLibraryUrlState({ offset: "2147483648" }).offset).toBe(
      2_147_483_647,
    );
    expect(parseLibraryUrlState({ offset: "999999999999999999999" }).offset).toBe(0);
    expect(parseLibraryUrlState({ q: ["a", "b"], offset: ["1"] }).q).toBe("");
  });

  it("builds bounded hrefs with defaults omitted", () => {
    expect(
      libraryHref({ visibility: "private", q: "", tag: "", offset: 0 }),
    ).toBe("/admin/media/library");
    expect(
      libraryHref({ visibility: "public", q: "hero name", tag: TAG, offset: 24 }),
    ).toBe(
      `/admin/media/library?visibility=public&q=hero+name&tag=${TAG}&offset=24`,
    );
  });

  it("preserves filters across tabs and resets pagination on tab/filter changes", () => {
    const state = { visibility: "public" as const, q: "hero", tag: TAG, offset: 24 };
    expect(libraryTabHref(state, "private")).toBe(
      `/admin/media/library?q=hero&tag=${TAG}`,
    );
    expect(libraryTabHref(state, "public")).toBe(
      `/admin/media/library?visibility=public&q=hero&tag=${TAG}`,
    );
    expect(libraryPageHref(state, 48)).toBe(
      `/admin/media/library?visibility=public&q=hero&tag=${TAG}&offset=48`,
    );
    expect(libraryPageHref(state, -1)).toBe(
      `/admin/media/library?visibility=public&q=hero&tag=${TAG}`,
    );
    expect(libraryClearTagHref(state)).toBe(
      "/admin/media/library?visibility=public&q=hero",
    );
    expect(libraryClearFiltersHref(state)).toBe(
      "/admin/media/library?visibility=public",
    );
  });
});
