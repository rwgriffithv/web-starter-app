import { describe, expect, it } from "vitest";
import {
  isValidTagId,
  parseLimitOption,
  parseOffsetOption,
  parsePickerKindsOption,
  parsePickerTargetOption,
  parseSearchQuery,
  parseTagIdList,
  parseVisibilityOption,
} from "./media-input";

const TAG = "a".repeat(64);
const OTHER = "b".repeat(64);

describe("media-input", () => {
  it("validates tag ids against the 64-lowercase-hex format", () => {
    expect(isValidTagId(TAG)).toBe(true);
    expect(isValidTagId("A".repeat(64))).toBe(false);
    expect(isValidTagId("a".repeat(63))).toBe(false);
    expect(isValidTagId("g".repeat(64))).toBe(false);
    expect(isValidTagId(5)).toBe(false);
  });

  it("parses tag id arrays with the service ordering of validation and dedupe", () => {
    expect(parseTagIdList(undefined)).toEqual({ ok: true, tagIds: [] });
    expect(parseTagIdList(undefined, { required: true })).toEqual({
      ok: false,
      code: "invalid_tags",
    });
    expect(parseTagIdList(null)).toEqual({ ok: false, code: "invalid_tags" });
    expect(parseTagIdList("bad")).toEqual({ ok: false, code: "invalid_tags" });
    expect(parseTagIdList([1])).toEqual({ ok: false, code: "invalid_tags" });
    expect(parseTagIdList([TAG, "bad"])).toEqual({ ok: false, code: "invalid_tag_id" });
    expect(parseTagIdList([TAG, TAG, OTHER])).toEqual({
      ok: true,
      tagIds: [TAG, OTHER],
    });
    const thirtyTwo = Array.from({ length: 32 }, (_, index) =>
      index.toString(16).padStart(64, "0"),
    );
    expect(parseTagIdList([...thirtyTwo, thirtyTwo[0]])).toEqual({
      ok: true,
      tagIds: thirtyTwo,
    });
    expect(parseTagIdList([...thirtyTwo, OTHER])).toEqual({
      ok: false,
      code: "too_many_tags",
    });
  });

  it("bounds raw search queries by Unicode code points without normalizing", () => {
    expect(parseSearchQuery(undefined)).toEqual({ ok: true });
    expect(parseSearchQuery("")).toEqual({ ok: true });
    expect(parseSearchQuery("   ")).toEqual({ ok: true, value: "   " });
    expect(parseSearchQuery(5)).toEqual({ ok: false, code: "invalid_query" });
    expect(parseSearchQuery("x".repeat(128))).toEqual({
      ok: true,
      value: "x".repeat(128),
    });
    expect(parseSearchQuery("x".repeat(129))).toEqual({
      ok: false,
      code: "invalid_query",
    });
    expect(parseSearchQuery("😀".repeat(128))).toEqual({
      ok: true,
      value: "😀".repeat(128),
    });
  });

  it("parses bounded pagination and enum options", () => {
    expect(parseLimitOption(undefined, 20, 50)).toBe(20);
    expect(parseLimitOption(100, 20, 50)).toBe(50);
    expect(parseLimitOption(0, 20, 50)).toBeNull();
    expect(parseLimitOption(1.5, 20, 50)).toBeNull();
    expect(parseLimitOption("5", 20, 50)).toBeNull();

    expect(parseOffsetOption(undefined)).toBe(0);
    expect(parseOffsetOption(10)).toBe(10);
    expect(parseOffsetOption(Number.MAX_SAFE_INTEGER)).toBe(2_147_483_647);
    expect(parseOffsetOption(-1)).toBeNull();
    expect(parseOffsetOption(1.2)).toBeNull();

    expect(parseVisibilityOption("public")).toBe("public");
    expect(parseVisibilityOption("private")).toBe("private");
    expect(parseVisibilityOption("")).toBeNull();
    expect(parseVisibilityOption(undefined)).toBeNull();

    expect(parsePickerTargetOption("home")).toBe("home");
    expect(parsePickerTargetOption("admin")).toBe("admin");
    expect(parsePickerTargetOption("library")).toBeNull();
  });

  it("defaults picker kinds to image/video and rejects empty or disallowed kinds", () => {
    expect(parsePickerKindsOption(undefined)).toEqual(["image", "video"]);
    expect(parsePickerKindsOption(["video", "image", "video"])).toEqual([
      "video",
      "image",
    ]);
    for (const invalid of [[], ["audio"], ["document"], ["other"], "image", [5]]) {
      expect(parsePickerKindsOption(invalid)).toBeNull();
    }
  });
});
