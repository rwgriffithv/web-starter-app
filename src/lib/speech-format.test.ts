import { describe, expect, it } from "vitest";
import {
  appendDictation,
  applySpokenPunctuation,
  DEMO_DICTATION_MAX_CHARS,
  extractSpokenLineBreak,
  normalizeDictationCase,
  normalizeTtsText,
  sanitizeDictation,
  truncateCodePoints,
} from "./speech-format";

describe("sanitizeDictation", () => {
  it("removes controls and collapses whitespace", () => {
    expect(sanitizeDictation("  hello\u0000\tworld\u009f  ")).toBe("hello world");
  });

  it("keeps ordinary punctuation and unicode letters", () => {
    expect(sanitizeDictation("  café, ok!  ")).toBe("café, ok!");
  });
});

describe("normalizeTtsText", () => {
  it("collapses line breaks, controls, and repeated whitespace to one space", () => {
    expect(normalizeTtsText("  Hello\n\nworld\t!\u0000  ")).toBe("Hello world !");
    expect(normalizeTtsText("one\u2028two\u2029three")).toBe("one two three");
  });

  it("preserves punctuation and apostrophes", () => {
    expect(normalizeTtsText("Hello, how's it going?")).toBe("Hello, how's it going?");
  });

  it("returns an empty string when nothing speakable remains", () => {
    expect(normalizeTtsText(" \n\t\u0000 ")).toBe("");
  });
});

describe("truncateCodePoints", () => {
  it("counts astral characters as one and preserves short values", () => {
    expect(truncateCodePoints("hello", 8)).toBe("hello");
    expect(truncateCodePoints("😀😀😀", 2)).toBe("😀😀");
    expect(Array.from(truncateCodePoints("a😀b", 2))).toEqual(["a", "😀"]);
  });
});

describe("normalizeDictationCase", () => {
  it("sentence-cases all-uppercase text", () => {
    expect(normalizeDictationCase("HELLO WORLD")).toBe("Hello world");
  });

  it("preserves mixed case", () => {
    expect(normalizeDictationCase("iPhone is fine")).toBe("iPhone is fine");
  });

  it("handles a single I and digits-only text", () => {
    expect(normalizeDictationCase("I")).toBe("I");
    expect(normalizeDictationCase("12345")).toBe("12345");
  });
});

describe("applySpokenPunctuation", () => {
  it.each([
    ["hello comma", "hello,"],
    ["hello period", "hello."],
    ["hello full stop", "hello."],
    ["hello question mark", "hello?"],
    ["hello exclamation point", "hello!"],
    ["hello exclamation mark", "hello!"],
    ["hello semicolon", "hello;"],
    ["hello colon", "hello:"],
  ])("converts %s", (input, expected) => {
    expect(applySpokenPunctuation(input)).toBe(expected);
  });

  it("handles a command alone and trailing punctuation on the command", () => {
    expect(applySpokenPunctuation("comma")).toBe(",");
    expect(applySpokenPunctuation("hello comma.")).toBe("hello,");
  });

  it("keeps a stronger existing mark and replaces a weaker one", () => {
    expect(applySpokenPunctuation("hello. comma")).toBe("hello.");
    expect(applySpokenPunctuation("hello? period")).toBe("hello?");
    expect(applySpokenPunctuation("hello; comma")).toBe("hello,");
    expect(applySpokenPunctuation("hello, colon")).toBe("hello:");
  });

  it("only converts at the end of a segment", () => {
    expect(applySpokenPunctuation("comma hello")).toBe("comma hello");
  });
});

describe("extractSpokenLineBreak", () => {
  it.each([
    ["hello enter", "hello"],
    ["hello new line", "hello"],
    ["hello newline", "hello"],
    ["hello line break", "hello"],
    ["hello period enter", "hello period"],
    ["ENTER", ""],
  ])("extracts %s", (input, text) => {
    expect(extractSpokenLineBreak(input)).toEqual({ text, lineBreak: true });
  });

  it("only converts at the end of a segment", () => {
    expect(extractSpokenLineBreak("enter the room")).toEqual({
      text: "enter the room",
      lineBreak: false,
    });
    expect(extractSpokenLineBreak("hello")).toEqual({ text: "hello", lineBreak: false });
  });
});

describe("appendDictation", () => {
  it("appends with one boundary space and formats the segment", () => {
    const result = appendDictation("Existing text", "HELLO WORLD COMMA");
    expect(result).toEqual({ text: "Existing text Hello world,", appended: true, overflow: false });
  });

  it("appends a newline for trailing line-break commands", () => {
    expect(appendDictation("", "HELLO ENTER").text).toBe("Hello\n");
    expect(appendDictation("Existing text", "new line").text).toBe("Existing text\n");
    expect(appendDictation("Existing text", "hello enter").text).toBe("Existing text hello\n");
    expect(appendDictation("Existing text", "hello period enter").text).toBe(
      "Existing text hello.\n",
    );
    expect(appendDictation("", "ENTER").text).toBe("\n");
  });

  it("preserves enter when it is not the trailing command", () => {
    expect(appendDictation("", "enter the room").text).toBe("enter the room");
  });

  it("does not add a boundary space when the current text ends in whitespace", () => {
    expect(appendDictation("Existing ", "new", 100).text).toBe("Existing new");
  });

  it("returns an empty segment unchanged", () => {
    expect(appendDictation("text", " \u0000 ", 100)).toEqual({
      text: "text",
      appended: false,
      overflow: false,
    });
  });

  it("keeps the current text on overflow and reports it", () => {
    expect(appendDictation("12345", "6", 5)).toEqual({
      text: "12345",
      appended: false,
      overflow: true,
    });
    expect(appendDictation("123456", "7", 5)).toEqual({
      text: "123456",
      appended: false,
      overflow: true,
    });
  });

  it("measures the cap in code points", () => {
    expect(appendDictation("", "😀😀", 2).text).toBe("😀😀");
    expect(appendDictation("", "😀😀😀", 2).overflow).toBe(true);
  });

  it("uses the demo cap by default", () => {
    expect(DEMO_DICTATION_MAX_CHARS).toBe(5000);
  });
});
