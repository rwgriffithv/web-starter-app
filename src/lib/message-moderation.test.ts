import { describe, expect, it } from "vitest";
import {
  MESSAGE_MODERATION_TEXT_MAX_BYTES,
  isModerationText,
  moderationTextForPayload,
} from "./message-moderation";

describe("moderationTextForPayload", () => {
  it("joins subject and body with a line break", () => {
    expect(
      moderationTextForPayload({ kind: "demo_note", subject: "Hello", body: "Body text" }),
    ).toBe("Hello\nBody text");
  });

  it("includes string values nested in data deterministically", () => {
    expect(
      moderationTextForPayload({
        kind: "demo_note",
        subject: "Subject",
        body: "Body",
        data: {
          zeta: "last",
          alpha: { second: "two", first: "one" },
          list: ["a", 3, { inner: "nested" }, null],
          flag: true,
        },
      }),
    ).toBe("Subject\nBody\none\ntwo\na\nnested\nlast");
  });

  it("sorts object keys but keeps array order", () => {
    expect(
      moderationTextForPayload({
        kind: "demo_note",
        subject: "S",
        body: "B",
        data: { b: "second-key", a: ["first-item", "second-item"] },
      }),
    ).toBe("S\nB\nfirst-item\nsecond-item\nsecond-key");
  });

  it("omits absent data", () => {
    expect(
      moderationTextForPayload({ kind: "demo_note", subject: "Only subject", body: "" }),
    ).toBe("Only subject\n");
  });
});

describe("isModerationText", () => {
  it("accepts strings up to the shared byte bound", () => {
    expect(isModerationText("")).toBe(true);
    expect(isModerationText("a".repeat(MESSAGE_MODERATION_TEXT_MAX_BYTES))).toBe(true);
    expect(
      isModerationText("a".repeat(MESSAGE_MODERATION_TEXT_MAX_BYTES + 1)),
    ).toBe(false);
    expect(isModerationText(undefined)).toBe(false);
    expect(isModerationText(null)).toBe(false);
    expect(isModerationText(42)).toBe(false);
  });

  it("measures UTF-8 bytes rather than code units", () => {
    const twoByte = "é".repeat(MESSAGE_MODERATION_TEXT_MAX_BYTES / 2);
    expect(isModerationText(twoByte)).toBe(true);
    expect(isModerationText(`${twoByte}é`)).toBe(false);
  });
});

import {
  MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS,
  MESSAGE_MODERATION_MAX_LEXICON_TERMS,
  MESSAGE_MODERATION_MAX_REASON_BYTES,
  formatModerationBlockList,
  moderationBanSelfError,
  moderationWarningSelfError,
  parseModerationBanDurationInput,
  parseModerationBlockList,
  parseModerationReasonInput,
} from "./message-moderation";

describe("moderation admin helpers", () => {
  it("parses and formats the line-delimited block-word list", () => {
    expect(parseModerationBlockList("alpha\n  beta  \r\n\r\ngamma\r\n")).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(parseModerationBlockList("")).toEqual([]);
    expect(parseModerationBlockList(" \n\r\n\r \t")).toEqual([]);
    expect(parseModerationBlockList("a\nb\r\nc\r")).toEqual(["a", "b", "c"]);
    expect(formatModerationBlockList(["alpha", "beta"])).toBe("alpha\nbeta");
    expect(formatModerationBlockList([])).toBe("");
    expect(
      parseModerationBlockList(
        Array.from({ length: MESSAGE_MODERATION_MAX_LEXICON_TERMS }, () => "x").join("\n"),
      ),
    ).toHaveLength(MESSAGE_MODERATION_MAX_LEXICON_TERMS);
    expect(
      parseModerationBlockList(
        Array.from({ length: MESSAGE_MODERATION_MAX_LEXICON_TERMS + 1 }, () => "x").join("\n"),
      ),
    ).toBeNull();
    // Service validation owns normalization, duplicates, and term content.
    expect(parseModerationBlockList("  Alpha  \nALPHA\n  a long phrase  ")).toEqual([
      "Alpha",
      "ALPHA",
      "a long phrase",
    ]);
  });

  it("validates and trims moderation reasons with byte and control bounds", () => {
    expect(parseModerationReasonInput("  repeated spam  ")).toBe("repeated spam");
    expect(parseModerationReasonInput("a".repeat(MESSAGE_MODERATION_MAX_REASON_BYTES))).toBe(
      "a".repeat(MESSAGE_MODERATION_MAX_REASON_BYTES),
    );
    for (const invalid of [
      "",
      "   ",
      "a".repeat(MESSAGE_MODERATION_MAX_REASON_BYTES + 1),
      "line\nbreak",
      "tab\treason",
      "null\u0000byte",
    ]) {
      expect(parseModerationReasonInput(invalid)).toBeNull();
    }
    expect(parseModerationReasonInput("é".repeat(128))).toBe("é".repeat(128));
    expect(parseModerationReasonInput("é".repeat(129))).toBeNull();
  });

  it("parses strict ban durations and enforces the service bound", () => {
    expect(parseModerationBanDurationInput("1")).toBe(1);
    expect(parseModerationBanDurationInput(String(MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS))).toBe(
      MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS,
    );
    for (const invalid of [
      "",
      "0",
      "-1",
      "1.5",
      "1e3",
      "+10",
      " 10",
      "10 ",
      "010",
      String(MESSAGE_MODERATION_MAX_BAN_DURATION_SECONDS + 1),
    ]) {
      expect(parseModerationBanDurationInput(invalid), invalid).toBeNull();
    }
  });

  it("guards self actions", () => {
    expect(moderationWarningSelfError("self", "self")).toContain("your own account");
    expect(moderationWarningSelfError("self", "other")).toBeNull();
    expect(moderationBanSelfError("self", "self")).toContain("your own account");
    expect(moderationBanSelfError("self", "other")).toBeNull();
  });
});
