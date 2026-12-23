import { describe, expect, it } from "vitest";
import { THREAD_MAX_INDENT_DEPTH, buildThreadTree } from "./thread-tree";

const ROOT = "root";

function reply(id: string, replyToMessageId?: string) {
  return { id, ...(replyToMessageId === undefined ? {} : { replyToMessageId }) };
}

describe("buildThreadTree", () => {
  it("nests a chain under its parents in pre-order", () => {
    const rows = buildThreadTree(
      [reply("a", ROOT), reply("b", "a"), reply("c", "b")],
      { rootMessageId: ROOT },
    );
    expect(rows.map((row) => [row.item.id, row.depth, row.orphan])).toEqual([
      ["a", 1, false],
      ["b", 2, false],
      ["c", 3, false],
    ]);
  });

  it("keeps sibling order and interleaves subtrees", () => {
    const rows = buildThreadTree(
      [reply("a", ROOT), reply("b", ROOT), reply("a1", "a"), reply("b1", "b")],
      { rootMessageId: ROOT },
    );
    expect(rows.map((row) => row.item.id)).toEqual(["a", "a1", "b", "b1"]);
  });

  it("treats missing, purged, and self parents as orphans at depth 1", () => {
    const rows = buildThreadTree(
      [reply("a"), reply("b", "gone"), reply("c", "c")],
      { rootMessageId: ROOT },
    );
    expect(rows.map((row) => [row.item.id, row.depth, row.orphan])).toEqual([
      ["a", 1, false],
      ["b", 1, true],
      ["c", 1, true],
    ]);
  });

  it("breaks cycles instead of looping", () => {
    const rows = buildThreadTree(
      [reply("a", "b"), reply("b", "a")],
      { rootMessageId: ROOT },
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.depth === 1)).toBe(true);
  });

  it("clamps indentation at the cap and flags flattened rows", () => {
    const chain = Array.from({ length: THREAD_MAX_INDENT_DEPTH + 3 }, (_, index) =>
      reply(`m${index}`, index === 0 ? ROOT : `m${index - 1}`),
    );
    const rows = buildThreadTree(chain, { rootMessageId: ROOT });
    expect(rows.at(-1)?.depth).toBe(THREAD_MAX_INDENT_DEPTH);
    expect(rows.at(-1)?.flattened).toBe(true);
    expect(rows.filter((row) => row.flattened)).toHaveLength(3);
  });

  it("returns an empty tree for no items", () => {
    expect(buildThreadTree([], { rootMessageId: ROOT })).toEqual([]);
  });
});
