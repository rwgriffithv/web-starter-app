import { describe, expect, it } from "vitest";
import {
  MAX_CURSOR_STACK,
  MESSAGE_PAGE_LIMIT,
  MESSAGE_TAB_HREFS,
  cursorStackHref,
  inboxHref,
  nextCursorHref,
  nextCursorStack,
  nextHrefFor,
  normalizeInboxState,
  outboxHref,
  parseCursorStack,
  parseOpaqueCursor,
  previousCursorHref,
  previousCursorStack,
  previousHrefFor,
  queryHref,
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
    expect(inboxHref("active")).toBe("/messages/inbox");
    expect(inboxHref("active", ["a", "b"])).toBe("/messages/inbox?cursor=a&cursor=b");
    expect(inboxHref("archived")).toBe("/messages/inbox?state=archived");
    expect(inboxHref("archived", ["a", "b"])).toBe(
      "/messages/inbox?state=archived&cursor=a&cursor=b",
    );
    expect(outboxHref()).toBe("/messages/outbox");
    expect(outboxHref(["a", "b"])).toBe("/messages/outbox?cursor=a&cursor=b");
  });

  it("builds next, previous, and start-over links", () => {
    expect(nextHrefFor("/messages/inbox", "active", [], "next")).toBe(
      "/messages/inbox?cursor=next",
    );
    expect(nextHrefFor("/messages/inbox", "archived", ["a"], "next")).toBe(
      "/messages/inbox?state=archived&cursor=a&cursor=next",
    );
    expect(nextHrefFor("/messages/inbox", "active", [], undefined)).toBeNull();
    expect(previousHrefFor("/messages/inbox", "archived", ["a", "b"])).toBe(
      "/messages/inbox?state=archived&cursor=a",
    );
    expect(previousHrefFor("/messages/inbox", "active", [])).toBeNull();
    expect(startOverHrefFor("/messages/inbox", "archived")).toBe(
      "/messages/inbox?state=archived",
    );
    expect(startOverHrefFor("/messages/outbox", "active")).toBe("/messages/outbox");
  });

  it("keeps tabs cursor-free and limits pages to 20", () => {
    expect(MESSAGE_PAGE_LIMIT).toBe(20);
    expect(MESSAGE_TAB_HREFS).toEqual({
      conversations: "/messages",
      inbox: "/messages/inbox",
      outbox: "/messages/outbox",
      send: "/messages/new",
      settings: "/messages/settings",
    });
    for (const href of Object.values(MESSAGE_TAB_HREFS)) {
      expect(href).not.toContain("cursor=");
    }
  });
});


describe("opaque cursors and route query hrefs", () => {
  it("validates single opaque cursor params and rejects repeated/blank/overlong/control values", () => {
    expect(parseOpaqueCursor(undefined)).toEqual({ valid: true });
    expect(parseOpaqueCursor("abc")).toEqual({ valid: true, cursor: "abc" });
    expect(parseOpaqueCursor("x".repeat(1024))).toEqual({ valid: true, cursor: "x".repeat(1024) });
    expect(parseOpaqueCursor("")).toEqual({ valid: false });
    expect(parseOpaqueCursor(["a", "b"])).toEqual({ valid: false });
    expect(parseOpaqueCursor("x".repeat(1025))).toEqual({ valid: false });
    expect(parseOpaqueCursor("has space")).toEqual({ valid: false });
    expect(parseOpaqueCursor("bad\u0000")).toEqual({ valid: false });
    expect(parseOpaqueCursor("ok", 2)).toEqual({ valid: true, cursor: "ok" });
    expect(parseOpaqueCursor("long", 2)).toEqual({ valid: false });
  });

  it("builds encoded query hrefs omitting undefined and empty values", () => {
    expect(queryHref("/messages/groups/g1", [])).toBe("/messages/groups/g1");
    expect(
      queryHref("/messages/groups/g1", [
        ["cursor", "a b"],
        ["membersCursor", undefined],
        ["empty", ""],
        ["thread", "x&y"],
      ]),
    ).toBe("/messages/groups/g1?cursor=a+b&thread=x%26y");
  });

  it("builds route cursor stack links with sliding next and previous behavior", () => {
    expect(cursorStackHref("/messages/groups", [])).toBe("/messages/groups");
    expect(cursorStackHref("/messages/groups", ["a", "b"])).toBe(
      "/messages/groups?cursor=a&cursor=b",
    );
    expect(nextCursorHref("/messages/groups", [], undefined)).toBeNull();
    expect(nextCursorHref("/messages/groups", ["a"], "b")).toBe(
      "/messages/groups?cursor=a&cursor=b",
    );
    expect(previousCursorHref("/messages/groups", [])).toBeNull();
    expect(previousCursorHref("/messages/groups", ["a", "b"])).toBe(
      "/messages/groups?cursor=a",
    );
  });
});
