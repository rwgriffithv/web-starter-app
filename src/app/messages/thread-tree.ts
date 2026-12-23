/**
 * Tree projection for thread replies. The message server stores replies flat
 * with a parent edge (`replyToMessageId`); this helper turns one page of them
 * into a stable pre-order walk for display.
 */
export interface ThreadTreeInput {
  id: string;
  replyToMessageId?: string | undefined;
}

export interface ThreadTreeRow<T extends ThreadTreeInput> {
  item: T;
  /** Display depth: a reply to the thread root is 1. */
  depth: number;
  /** True when the real depth exceeds the cap and indentation was clamped. */
  flattened: boolean;
  /** True when the parent is missing from this page or was purged. */
  orphan: boolean;
}

/** Maximum indentation level; deeper replies keep their place at the cap. */
export const THREAD_MAX_INDENT_DEPTH = 6;

function createsCycle<T extends ThreadTreeInput>(
  byId: ReadonlyMap<string, T>,
  itemId: string,
  parentId: string,
): boolean {
  const seen = new Set<string>();
  let current: string | undefined = parentId;
  while (current !== undefined && !seen.has(current)) {
    if (current === itemId) return true;
    seen.add(current);
    current = byId.get(current)?.replyToMessageId;
  }
  return false;
}

export function buildThreadTree<T extends ThreadTreeInput>(
  items: readonly T[],
  options: { rootMessageId: string; maxDepth?: number },
): ThreadTreeRow<T>[] {
  const maxDepth = options.maxDepth ?? THREAD_MAX_INDENT_DEPTH;
  const byId = new Map<string, T>();
  for (const item of items) byId.set(item.id, item);

  const ROOT = "";
  const children = new Map<string, T[]>();
  const orphaned = new Set<string>();
  const attach = (parentKey: string, item: T) => {
    const bucket = children.get(parentKey);
    if (bucket === undefined) children.set(parentKey, [item]);
    else bucket.push(item);
  };

  for (const item of items) {
    const parentId = item.replyToMessageId;
    if (parentId === undefined || parentId === "" || parentId === options.rootMessageId) {
      attach(ROOT, item);
      continue;
    }
    if (
      parentId === item.id ||
      !byId.has(parentId) ||
      createsCycle(byId, item.id, parentId)
    ) {
      orphaned.add(item.id);
      attach(ROOT, item);
      continue;
    }
    attach(parentId, item);
  }

  const rows: ThreadTreeRow<T>[] = [];
  const visit = (parentKey: string, realDepth: number) => {
    for (const item of children.get(parentKey) ?? []) {
      rows.push({
        item,
        depth: Math.min(realDepth, maxDepth),
        flattened: realDepth > maxDepth,
        orphan: orphaned.has(item.id),
      });
      visit(item.id, realDepth + 1);
    }
  };
  visit(ROOT, 1);
  return rows;
}
