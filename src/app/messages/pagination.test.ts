import { describe, expect, it } from "vitest";
import {
  MAX_CURSOR_STACK,
  MESSAGE_PAGE_LIMIT,
  MESSAGE_TAB_HREFS,
  inboxHref,
  nextCursorStack,
  nextHrefFor,
  normalizeInboxState,
  outboxHref,
  parseCursorStack,
  previousCursorStack,
  previousHrefFor,
  startOverHrefFor,
  topCursor,
} from "./pagination";

describe("inbox state normalization", () => {
  it("selects archived only for a single string archived and normalizes all other shapes to active", () => {
    expect(normalizeInboxState("archived")).toBe("archived");
    expect(normalizeInboxState("active")).toBe("active");
    expect(normalizeInboxState("all")).toBe("active");
    expect(normalizeInboxState(["archived"])).toBe("active");
    expect(normalizeInboxState(["active", "archived"])).toBe("active");
    expect(normalizeInboxState("unknown")).toBe("active");
    expect(normalizeInboxState(undefined)).toBe("active");
  });
});

describe("cursor stack parsing", () => {
  it("parses absent, single, repeated, and empty-array values", () => {
    expect(parseCursorStack(undefined)).toEqual({ valid: true, stack: [] });
    expect(parseCursorStack("abc")).toEqual({ valid: true, stack: ["abc"] });
    expect(parseCursorStack(["a", "b"])).toEqual({ valid: true, stack: ["a", "b"] });
    expect(parseCursorStack([])).toEqual({ valid: true, stack: [] });
  });

  it("rejects stacks over the cap and any empty, whitespace, control, or overlong cursor", () => {
    expect(parseCursorStack(Array.from({ length: MAX_CURSOR_STACK + 1 }, (_, i) => `c${i}`))).toEqual({
      valid: false,
    });
    expect(parseCursorStack("")).toEqual({ valid: false });
    expect(parseCursorStack(["a", ""])).toEqual({ valid: false });
    expect(parseCursorStack("has space")).toEqual({ valid: false });
    expect(parseCursorStack("bad\u0000cursor")).toEqual({ valid: false });
    expect(parseCursorStack("x".repeat(257))).toEqual({ valid: false });
    expect(parseCursorStack("x".repeat(256))).toEqual({ valid: true, stack: ["x".repeat(256)] });
  });

  it("sends only the top stack value and slides at the 20 cap", () => {
    expect(topCursor([])).toBeUndefined();
    expect(topCursor(["a", "b"])).toBe("b");
    expect(nextCursorStack(["a"], "b")).toEqual(["a", "b"]);
    const full = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const slid = nextCursorStack(full, "next");
    expect(slid).toHaveLength(20);
    expect(slid[0]).toBe("c1");
    expect(slid[19]).toBe("next");
    expect(previousCursorStack(["a", "b"])).toEqual(["a"]);
    expect(previousCursorStack([])).toEqual([]);
  });
});

describe("list hrefs", () => {
  it("preserves normalized archived state only for the inbox and repeats cursor history", () => {
    expect(inboxHref("active")).toBe("/messages");
    expect(inboxHref("active", ["a", "b"])).toBe("/messages?cursor=a&cursor=b");
    expect(inboxHref("archived")).toBe("/messages?state=archived");
    expect(inboxHref("archived", ["a", "b"])).toBe(
      "/messages?state=archived&cursor=a&cursor=b",
    );
    expect(outboxHref()).toBe("/messages/outbox");
    expect(outboxHref(["a", "b"])).toBe("/messages/outbox?cursor=a&cursor=b");
  });

  it("builds next, previous, and start-over links", () => {
    expect(nextHrefFor("/messages", "active", [], "next")).toBe("/messages?cursor=next");
    expect(nextHrefFor("/messages", "archived", ["a"], "next")).toBe(
      "/messages?state=archived&cursor=a&cursor=next",
    );
    expect(nextHrefFor("/messages", "active", [], undefined)).toBeNull();
    expect(previousHrefFor("/messages", "archived", ["a", "b"])).toBe(
      "/messages?state=archived&cursor=a",
    );
    expect(previousHrefFor("/messages", "active", [])).toBeNull();
    expect(startOverHrefFor("/messages", "archived")).toBe("/messages?state=archived");
    expect(startOverHrefFor("/messages/outbox", "active")).toBe("/messages/outbox");
  });

  it("keeps tabs cursor-free and limits pages to 20", () => {
    expect(MESSAGE_PAGE_LIMIT).toBe(20);
    expect(MESSAGE_TAB_HREFS).toEqual({
      inbox: "/messages",
      archived: "/messages?state=archived",
      outbox: "/messages/outbox",
      send: "/messages/new",
      settings: "/messages/settings",
    });
    for (const href of Object.values(MESSAGE_TAB_HREFS)) {
      expect(href).not.toContain("cursor=");
    }
  });
});
