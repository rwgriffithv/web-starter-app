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
