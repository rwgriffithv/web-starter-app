export const MESSAGE_PAGE_LIMIT = 20;
export const MAX_CURSOR_STACK = 20;

export type MessageListState = "active" | "archived";
export type MessageListPath = "/messages" | "/messages/outbox";
export type MessageTabKey = "inbox" | "archived" | "outbox" | "send" | "settings";

export const MESSAGE_TAB_HREFS: Record<MessageTabKey, string> = {
  inbox: "/messages",
  archived: "/messages?state=archived",
  outbox: "/messages/outbox",
  send: "/messages/new",
  settings: "/messages/settings",
};

/**
 * Only a single string `state=archived` selects archived. Service-valid `all`,
 * repeated params, and unknown values normalize to active.
 */
export function normalizeInboxState(raw: string | string[] | undefined): MessageListState {
  return typeof raw === "string" && raw === "archived" ? "archived" : "active";
}

function isVisibleCursor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const chars = Array.from(value);
  if (chars.length < 1 || chars.length > 256) return false;
  return chars.every(
    (ch) => !/\s/u.test(ch) && !/[\p{Cc}\p{Cf}]/u.test(ch),
  );
}

export type ParsedCursorStack =
  | { valid: true; stack: string[] }
  | { valid: false };

/**
 * Parse repeated `?cursor=` params into a bounded navigation stack. Only the
 * top/last value is ever sent to the service as the single `cursor` param.
 */
export function parseCursorStack(raw: string | string[] | undefined): ParsedCursorStack {
  if (raw === undefined) return { valid: true, stack: [] };
  const values = Array.isArray(raw) ? raw : [raw];
  if (values.length > MAX_CURSOR_STACK) return { valid: false };
  for (const value of values) {
    if (!isVisibleCursor(value)) return { valid: false };
  }
  return { valid: true, stack: [...values] };
}

export function topCursor(stack: string[]): string | undefined {
  return stack.length > 0 ? stack[stack.length - 1] : undefined;
}

/** Append the next service cursor, sliding (dropping the oldest) at the cap. */
export function nextCursorStack(stack: string[], nextCursor: string): string[] {
  if (stack.length >= MAX_CURSOR_STACK) {
    return [...stack.slice(1), nextCursor];
  }
  return [...stack, nextCursor];
}

export function previousCursorStack(stack: string[]): string[] {
  return stack.slice(0, -1);
}

function buildListHref(
  path: MessageListPath,
  state: MessageListState,
  cursors: string[],
): string {
  const params = new URLSearchParams();
  if (path === "/messages" && state === "archived") params.set("state", "archived");
  for (const cursor of cursors) params.append("cursor", cursor);
  const query = params.toString();
  return query === "" ? path : `${path}?${query}`;
}

export function inboxHref(state: MessageListState, cursors: string[] = []): string {
  return buildListHref("/messages", state, cursors);
}

export function outboxHref(cursors: string[] = []): string {
  return buildListHref("/messages/outbox", "active", cursors);
}

export function listHref(
  path: MessageListPath,
  state: MessageListState,
  cursors: string[] = [],
): string {
  return buildListHref(path, state, cursors);
}

export function nextHrefFor(
  path: MessageListPath,
  state: MessageListState,
  stack: string[],
  nextCursor: string | undefined,
): string | null {
  if (nextCursor === undefined) return null;
  return listHref(path, state, nextCursorStack(stack, nextCursor));
}

export function previousHrefFor(
  path: MessageListPath,
  state: MessageListState,
  stack: string[],
): string | null {
  if (stack.length === 0) return null;
  return listHref(path, state, previousCursorStack(stack));
}

export function startOverHrefFor(path: MessageListPath, state: MessageListState): string {
  return listHref(path, state, []);
}
