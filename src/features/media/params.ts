import type { MediaVisibility } from "@/lib/media-manifest";

export interface LibraryUrlState {
  visibility: MediaVisibility;
  q: string;
  tag: string;
  offset: number;
}

export type LibrarySearchParams = Record<string, unknown>;

const MAX_TAG_PARAM_LENGTH = 128;
const MAX_OFFSET = 2_147_483_647;

function singleParam(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Parse the bounded library URL state. Unknown/absent visibility defaults to
 * private; malformed/overlong values fall back without leaking across tabs.
 * A present malformed tag value is preserved so the page can render an
 * explicit unavailable-filter state instead of silently ignoring it.
 */
export function parseLibraryUrlState(params: LibrarySearchParams): LibraryUrlState {
  const visibility: MediaVisibility = params.visibility === "public" ? "public" : "private";
  const rawQuery = singleParam(params.q) ?? "";
  const q = Array.from(rawQuery).length <= 128 ? rawQuery : "";
  const rawTag = singleParam(params.tag) ?? "";
  const tag = rawTag.length > MAX_TAG_PARAM_LENGTH ? rawTag.slice(0, MAX_TAG_PARAM_LENGTH) : rawTag;
  const rawOffset = singleParam(params.offset);
  let offset = 0;
  if (rawOffset !== undefined && /^\d+$/.test(rawOffset)) {
    const parsed = Number(rawOffset);
    if (Number.isSafeInteger(parsed)) offset = Math.min(parsed, MAX_OFFSET);
  }
  return { visibility, q, tag, offset };
}

export function libraryHref(state: LibraryUrlState): string {
  const params = new URLSearchParams();
  if (state.visibility === "public") params.set("visibility", "public");
  if (state.q !== "") params.set("q", state.q);
  if (state.tag !== "") params.set("tag", state.tag);
  if (state.offset > 0) params.set("offset", String(state.offset));
  const query = params.toString();
  return query ? `/admin/media/library?${query}` : "/admin/media/library";
}

/** Switching tabs preserves search/tag filters and resets pagination. */
export function libraryTabHref(state: LibraryUrlState, visibility: MediaVisibility): string {
  return libraryHref({ ...state, visibility, offset: 0 });
}

export function libraryPageHref(state: LibraryUrlState, offset: number): string {
  return libraryHref({ ...state, offset: Math.max(0, offset) });
}

export function libraryClearTagHref(state: LibraryUrlState): string {
  return libraryHref({ ...state, tag: "", offset: 0 });
}

export function libraryClearFiltersHref(state: LibraryUrlState): string {
  return libraryHref({ ...state, q: "", tag: "", offset: 0 });
}

export function libraryRouteQuery(state: LibraryUrlState): Record<string, string> {
  const params = new URLSearchParams(libraryHref(state).split("?")[1] ?? "");
  const out: Record<string, string> = {};
  for (const [key, value] of params) out[key] = value;
  return out;
}
