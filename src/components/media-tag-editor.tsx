"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import {
  createLibraryTagAction,
  deleteLibraryTagAction,
  listLibraryTagsAction,
  renameLibraryTagAction,
  setLibraryItemTagsAction,
} from "@/app/admin/media/library/actions";
import {
  libraryClearTagHref,
  libraryHref,
} from "@/app/admin/media/library/params";
import {
  MEDIA_TAG_PAGE_SIZE,
  type MediaReferenceTagView,
  type MediaTagPageView,
  type MediaTagView,
} from "@/lib/media-admin-types";
import type { MediaVisibility } from "@/lib/media-manifest";

function countLabel(count: number): string {
  return `${count} namespace-wide reference${count === 1 ? "" : "s"}`;
}

function rangeLabel(offset: number, count: number, total: number): string {
  if (total === 0) return "Showing 0 of 0 tags";
  if (count === 0) return `Showing 0 of ${total} tags`;
  return `Showing ${offset + 1}–${offset + count} of ${total} tags`;
}

function actionExceptionMessage(_error: unknown): string {
  return "The tag request could not be completed. Try again.";
}

export interface MediaTagEditorProps {
  initialTags: MediaTagView[];
  initialTotal: number;
  initialLimit?: number;
  unavailable?: boolean;
}

interface TagRowProps {
  tag: MediaTagView;
  pending: boolean;
  onRename: (tagId: string, name: string) => void;
  onDelete: (tag: MediaTagView) => void;
}

function TagRow({ tag, pending, onRename, onDelete }: TagRowProps) {
  const [name, setName] = useState(tag.name);
  return (
    <li className="media-tag-row">
      <form
        className="media-tag-rename"
        onSubmit={(event) => {
          event.preventDefault();
          onRename(tag.id, name);
        }}
      >
        <label className="media-visually-hidden" htmlFor={`tag-name-${tag.id}`}>
          Rename tag {tag.name}
        </label>
        <input
          id={`tag-name-${tag.id}`}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={pending}
          aria-label={`Rename tag ${tag.name}`}
        />
        <button
          type="submit"
          className="btn btn-outline"
          disabled={pending || name === tag.name}
          aria-label={`Save rename for ${tag.name}`}
        >
          Rename
        </button>
      </form>
      <span className="media-tag-count">{countLabel(tag.referenceCount)}</span>
      <button
        type="button"
        className="btn btn-outline"
        disabled={pending}
        onClick={() => onDelete(tag)}
        aria-label={`Delete tag ${tag.name}`}
      >
        Delete
      </button>
    </li>
  );
}

/** Tag CRUD and namespace-wide tag list with search/pagination. */
export function MediaTagEditor({
  initialTags,
  initialTotal,
  initialLimit = MEDIA_TAG_PAGE_SIZE,
  unavailable = false,
}: MediaTagEditorProps) {
  const router = useRouter();
  const [editorState, setEditorState] = useState<{
    baseTags: MediaTagView[];
    baseTotal: number;
    baseLimit: number;
    tags: MediaTagView[];
    total: number;
    limit: number;
    offset: number;
    appliedQuery: string;
  }>(() => ({
    baseTags: initialTags,
    baseTotal: initialTotal,
    baseLimit: initialLimit,
    tags: initialTags,
    total: initialTotal,
    limit: initialLimit,
    offset: 0,
    appliedQuery: "",
  }));
  // A fresh server render (page refresh after any tag or card action) replaces
  // local pagination/search state with the new first page from the server.
  const synced =
    editorState.baseTags === initialTags &&
    editorState.baseTotal === initialTotal &&
    editorState.baseLimit === initialLimit;
  const tags = synced ? editorState.tags : initialTags;
  const total = synced ? editorState.total : initialTotal;
  const limit = synced ? editorState.limit : initialLimit;
  const offset = synced ? editorState.offset : 0;
  const appliedQuery = synced ? editorState.appliedQuery : "";
  const [queryInput, setQueryInput] = useState("");
  const [newName, setNewName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listUnavailable, setListUnavailable] = useState(unavailable);

  function applyPage(page: MediaTagPageView, query: string): void {
    setEditorState({
      baseTags: initialTags,
      baseTotal: initialTotal,
      baseLimit: initialLimit,
      tags: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      appliedQuery: query,
    });
  }

  async function fetchPage(
    query: string,
    nextOffset: number,
  ): Promise<MediaTagPageView | null> {
    let requestOffset = nextOffset;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await listLibraryTagsAction({
          offset: requestOffset,
          limit,
          ...(query === "" ? {} : { q: query }),
        });
        if (!result.success || !result.data) {
          setError(result.error ?? "Could not load tags.");
          return null;
        }
        const page = result.data;
        if (page.offset > 0 && page.items.length === 0) {
          const lastOffset =
            page.total === 0
              ? 0
              : Math.floor((page.total - 1) / page.limit) * page.limit;
          if (lastOffset !== requestOffset) {
            requestOffset = lastOffset;
            continue;
          }
        }
        setListUnavailable(false);
        return page;
      } catch (caught) {
        setError(actionExceptionMessage(caught));
        return null;
      }
    }
    return null;
  }

  async function runListChange(
    query: string,
    nextOffset: number,
    successNotice?: string,
  ): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const page = await fetchPage(query, nextOffset);
      if (page) {
        applyPage(page, query);
        if (successNotice) setNotice(successNotice);
      }
    } finally {
      setPending(false);
    }
  }

  async function handleCreate(): Promise<void> {
    if (pending) return;
    if (newName.length === 0) {
      setError("Enter a tag name.");
      return;
    }
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await createLibraryTagAction({ name: newName });
      if (!result.success || !result.data) {
        setError(result.error ?? "Failed to create the tag.");
        return;
      }
      setNewName("");
      const page = await fetchPage(appliedQuery, 0);
      if (page) applyPage(page, appliedQuery);
      setNotice("Tag created.");
      router.refresh();
    } catch (caught) {
      setError(actionExceptionMessage(caught));
    } finally {
      setPending(false);
    }
  }

  async function handleRename(tagId: string, name: string): Promise<void> {
    if (pending) return;
    if (name.length === 0) {
      setError("Enter a tag name.");
      return;
    }
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await renameLibraryTagAction({ tagId, name });
      if (!result.success || !result.data) {
        setError(result.error ?? "Failed to rename the tag.");
        return;
      }
      const page = await fetchPage(appliedQuery, offset);
      if (page) applyPage(page, appliedQuery);
      setNotice("Tag renamed.");
      router.refresh();
    } catch (caught) {
      setError(actionExceptionMessage(caught));
    } finally {
      setPending(false);
    }
  }

  async function handleDelete(tag: MediaTagView): Promise<void> {
    if (pending) return;
    if (
      !window.confirm(
        `Delete tag "${tag.name}"? It will be removed from every reference; the references themselves stay.`,
      )
    ) {
      return;
    }
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const result = await deleteLibraryTagAction({ tagId: tag.id });
      if (!result.success) {
        setError(result.error ?? "Failed to delete the tag.");
        return;
      }
      const nextOffset =
        tags.length === 1 && offset > 0 ? Math.max(0, offset - limit) : offset;
      const page = await fetchPage(appliedQuery, nextOffset);
      if (page) applyPage(page, appliedQuery);
      setNotice("Tag deleted.");
      router.refresh();
    } catch (caught) {
      setError(actionExceptionMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="media-tag-panel" aria-labelledby="media-tags-heading">
      <h3 id="media-tags-heading">Tags</h3>
      <p className="media-tag-help">
        Tags belong to references, never to assets. Counts include live references
        across both Public and Private library tabs in this namespace.
      </p>

      <form
        className="media-tag-create"
        onSubmit={(event) => {
          event.preventDefault();
          void handleCreate();
        }}
      >
        <label htmlFor="media-tag-create-input">New tag name</label>
        <input
          id="media-tag-create-input"
          type="text"
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          disabled={pending}
          aria-label="New tag name"
        />
        <button type="submit" className="btn btn-outline" disabled={pending}>
          Create tag
        </button>
      </form>

      <form
        className="media-tag-search"
        onSubmit={(event) => {
          event.preventDefault();
          void runListChange(queryInput, 0);
        }}
      >
        <label htmlFor="media-tag-search-input">Search tags</label>
        <input
          id="media-tag-search-input"
          type="search"
          value={queryInput}
          onChange={(event) => setQueryInput(event.target.value)}
          disabled={pending}
          aria-label="Search tags"
        />
        <button type="submit" className="btn btn-outline" disabled={pending}>
          Search
        </button>
        {appliedQuery !== "" && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={pending}
            onClick={() => {
              setQueryInput("");
              void runListChange("", 0);
            }}
          >
            Clear search
          </button>
        )}
      </form>

      {error && (
        <p className="media-tag-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="media-tag-notice" role="status">
          {notice}
        </p>
      )}

      {listUnavailable && tags.length === 0 ? (
        <div className="media-tag-unavailable" role="status">
          <p>Tags are unavailable right now.</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={pending}
            onClick={() => void runListChange(appliedQuery, offset)}
          >
            Retry loading tags
          </button>
        </div>
      ) : tags.length === 0 ? (
        <p className="media-tag-empty">
          {appliedQuery === "" ? "No tags yet." : "No tags match that search."}
        </p>
      ) : (
        <ul className="media-tag-list">
          {tags.map((tag) => (
            <TagRow
              key={`${tag.id}:${tag.name}`}
              tag={tag}
              pending={pending}
              onRename={(tagId, name) => void handleRename(tagId, name)}
              onDelete={(target) => void handleDelete(target)}
            />
          ))}
        </ul>
      )}

      <div className="media-tag-pagination">
        <button
          type="button"
          className="btn btn-outline"
          disabled={pending || offset === 0}
          onClick={() =>
            void runListChange(appliedQuery, Math.max(0, offset - limit))
          }
        >
          Previous tags
        </button>
        <span className="media-tag-range">{rangeLabel(offset, tags.length, total)}</span>
        <button
          type="button"
          className="btn btn-outline"
          disabled={pending || offset + limit >= total}
          onClick={() => void runListChange(appliedQuery, offset + limit)}
        >
          Next tags
        </button>
      </div>
    </section>
  );
}

interface TagSelectorProps {
  initialTags: MediaTagView[];
  initialTotal: number;
  initialLimit?: number;
  unavailable?: boolean;
  ariaLabel: string;
  onPageError: (message: string | null) => void;
  onTagsLoaded: (page: {
    items: MediaTagView[];
    total: number;
    limit: number;
    offset: number;
  }) => void;
  disabled: boolean;
}

interface TagSelectorState {
  baseTags: MediaTagView[];
  baseTotal: number;
  baseLimit: number;
  tags: MediaTagView[];
  total: number;
  limit: number;
  offset: number;
}

function useTagSelectorPage({
  initialTags,
  initialTotal,
  initialLimit = MEDIA_TAG_PAGE_SIZE,
  unavailable = false,
  onPageError,
  onTagsLoaded,
}: Omit<TagSelectorProps, "ariaLabel" | "disabled">) {
  const [state, setState] = useState<TagSelectorState>(() => ({
    baseTags: initialTags,
    baseTotal: initialTotal,
    baseLimit: initialLimit,
    tags: initialTags,
    total: initialTotal,
    limit: initialLimit,
    offset: 0,
  }));
  // A fresh server render (page refresh after a tag mutation) replaces local
  // pagination/search state with the new first page from the server.
  const synced =
    state.baseTags === initialTags &&
    state.baseTotal === initialTotal &&
    state.baseLimit === initialLimit;
  const tags = synced ? state.tags : initialTags;
  const total = synced ? state.total : initialTotal;
  const limit = synced ? state.limit : initialLimit;
  const offset = synced ? state.offset : 0;
  const [queryInput, setQueryInput] = useState("");
  const [pending, setPending] = useState(false);
  const [listUnavailable, setListUnavailable] = useState(unavailable);

  async function load(query: string, nextOffset: number): Promise<void> {
    if (pending) return;
    setPending(true);
    onPageError(null);
    try {
      const result = await listLibraryTagsAction({
        offset: nextOffset,
        limit,
        ...(query === "" ? {} : { q: query }),
      });
      if (!result.success || !result.data) {
        onPageError(result.error ?? "Could not load tags.");
        return;
      }
      setState({
        baseTags: initialTags,
        baseTotal: initialTotal,
        baseLimit: initialLimit,
        tags: result.data.items,
        total: result.data.total,
        limit: result.data.limit,
        offset: result.data.offset,
      });
      setListUnavailable(false);
      onTagsLoaded(result.data);
    } catch (caught) {
      onPageError(actionExceptionMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return {
    tags,
    total,
    limit,
    offset,
    queryInput,
    setQueryInput,
    pending,
    listUnavailable,
    load,
  };
}

export interface MediaTagFilterProps {
  visibility: MediaVisibility;
  q: string;
  selectedTagId: string;
  initialTags: MediaTagView[];
  initialTotal: number;
  initialLimit?: number;
  unavailable?: boolean;
}

/** Searchable, paginated single-select tag filter backed by a Server Action. */
export function MediaTagFilter({
  visibility,
  q,
  selectedTagId,
  initialTags,
  initialTotal,
  initialLimit = MEDIA_TAG_PAGE_SIZE,
  unavailable = false,
}: MediaTagFilterProps) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const selectorRef = useId();
  const selector = useTagSelectorPage({
    initialTags,
    initialTotal,
    initialLimit,
    unavailable,
    onPageError: setError,
    onTagsLoaded: () => undefined,
  });

  function chooseTag(tagId: string): void {
    router.push(libraryHref({ visibility, q, tag: tagId, offset: 0 }));
  }

  function clearTag(): void {
    router.push(libraryClearTagHref({ visibility, q, tag: selectedTagId, offset: 0 }));
  }

  return (
    <fieldset className="media-tag-filter" aria-label="Filter library by tag">
      <legend>Filter by tag</legend>
      <form
        className="media-tag-search"
        onSubmit={(event) => {
          event.preventDefault();
          void selector.load(selector.queryInput, 0);
        }}
      >
        <label htmlFor={`${selectorRef}-search`}>Search filter tags</label>
        <input
          id={`${selectorRef}-search`}
          type="search"
          value={selector.queryInput}
          onChange={(event) => selector.setQueryInput(event.target.value)}
          disabled={selector.pending}
          aria-label="Search filter tags"
        />
        <button type="submit" className="btn btn-outline" disabled={selector.pending}>
          Search tags
        </button>
        {selectedTagId !== "" && (
          <button
            type="button"
            className="btn btn-outline"
            disabled={selector.pending}
            onClick={clearTag}
          >
            Clear tag filter
          </button>
        )}
      </form>
      {error && (
        <p className="media-tag-error" role="alert">
          {error}
        </p>
      )}
      {selector.listUnavailable && selector.tags.length === 0 ? (
        <div className="media-tag-unavailable" role="status">
          <p>Tag options are unavailable right now.</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={selector.pending}
            onClick={() => void selector.load("", selector.offset)}
          >
            Retry loading tags
          </button>
        </div>
      ) : selector.tags.length === 0 ? (
        <p className="media-tag-empty">No tags available to filter.</p>
      ) : (
        <ul className="media-tag-options">
          {selector.tags.map((tag) => (
            <li key={tag.id}>
              <button
                type="button"
                className="media-tag-option"
                aria-pressed={tag.id === selectedTagId}
                disabled={selector.pending}
                onClick={() => chooseTag(tag.id)}
              >
                <span>{tag.name}</span>{" "}
                <span className="media-tag-count">{countLabel(tag.referenceCount)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="media-tag-pagination">
        <button
          type="button"
          className="btn btn-outline"
          disabled={selector.pending || selector.offset === 0}
          onClick={() =>
            void selector.load(
              selector.queryInput,
              Math.max(0, selector.offset - selector.limit),
            )
          }
        >
          Previous tags
        </button>
        <span className="media-tag-range">
          {rangeLabel(selector.offset, selector.tags.length, selector.total)}
        </span>
        <button
          type="button"
          className="btn btn-outline"
          disabled={
            selector.pending || selector.offset + selector.limit >= selector.total
          }
          onClick={() =>
            void selector.load(selector.queryInput, selector.offset + selector.limit)
          }
        >
          Next tags
        </button>
      </div>
    </fieldset>
  );
}

export interface MediaTagAssignmentProps {
  mediaId: string;
  label: string;
  assignedTags: MediaReferenceTagView[];
  initialTags: MediaTagView[];
  initialTotal: number;
  initialLimit?: number;
}

/** Per-reference tag assignment control using imported Server Actions. */
export function MediaTagAssignment({
  mediaId,
  label,
  assignedTags,
  initialTags,
  initialTotal,
  initialLimit = MEDIA_TAG_PAGE_SIZE,
}: MediaTagAssignmentProps) {
  const router = useRouter();
  const [saved, setSaved] = useState(() => ({
    base: assignedTags,
    tags: assignedTags,
  }));
  // Server refreshes (rename/delete or another action) replace local chips.
  const savedTags = saved.base === assignedTags ? saved.tags : assignedTags;
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(() => ({
    base: assignedTags,
    ids: assignedTags.map((tag) => tag.id),
  }));
  const selectedIds =
    selection.base === assignedTags ? selection.ids : assignedTags.map((tag) => tag.id);
  function setSelectedIds(updater: string[] | ((current: string[]) => string[])): void {
    setSelection((current) => {
      const currentIds =
        current.base === assignedTags ? current.ids : assignedTags.map((tag) => tag.id);
      return {
        base: assignedTags,
        ids: typeof updater === "function" ? updater(currentIds) : updater,
      };
    });
  }
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectorRef = useId();
  const selector = useTagSelectorPage({
    initialTags,
    initialTotal,
    initialLimit,
    onPageError: setError,
    onTagsLoaded: () => undefined,
  });

  function toggleTag(tagId: string): void {
    setSelectedIds((current) =>
      current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId],
    );
  }

  async function save(): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await setLibraryItemTagsAction({ mediaId, tagIds: selectedIds });
      if (!result.success || !result.data) {
        setError(result.error ?? "Failed to update the library item tags.");
        return;
      }
      setSaved({ base: assignedTags, tags: result.data.tags });
      setSelectedIds(result.data.tags.map((tag) => tag.id));
      setOpen(false);
      router.refresh();
    } catch (caught) {
      setError(actionExceptionMessage(caught));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="media-tag-assignment">
      {savedTags.length === 0 ? (
        <p className="media-tag-empty">No tags</p>
      ) : (
        <ul className="media-tag-list media-tag-assigned" aria-label={`Tags for ${label}`}>
          {savedTags.map((tag) => (
            <li key={tag.id} className="media-tag-chip">
              {tag.name}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="btn btn-outline"
        aria-expanded={open}
        aria-label={`Edit tags for ${label}`}
        disabled={pending}
        onClick={() => {
          if (!open) setSelectedIds(savedTags.map((tag) => tag.id));
          setOpen((value) => !value);
          setError(null);
        }}
      >
        {open ? "Close tags" : "Edit tags"}
      </button>
      {open && (
        <div
          className="media-tag-selector"
          role="group"
          aria-label={`Choose tags for ${label}`}
        >
          <form
            className="media-tag-search"
            onSubmit={(event) => {
              event.preventDefault();
              void selector.load(selector.queryInput, 0);
            }}
          >
            <label htmlFor={`${selectorRef}-search`}>Search tags</label>
            <input
              id={`${selectorRef}-search`}
              type="search"
              value={selector.queryInput}
              onChange={(event) => selector.setQueryInput(event.target.value)}
              disabled={pending || selector.pending}
              aria-label={`Search tags for ${label}`}
            />
            <button
              type="submit"
              className="btn btn-outline"
              disabled={pending || selector.pending}
            >
              Search
            </button>
          </form>
          {error && (
            <p className="media-tag-error" role="alert">
              {error}
            </p>
          )}
          {selector.listUnavailable && selector.tags.length === 0 ? (
            <div className="media-tag-unavailable" role="status">
              <p>Tag options are unavailable right now.</p>
              <button
                type="button"
                className="btn btn-outline"
                disabled={pending || selector.pending}
                onClick={() => void selector.load("", selector.offset)}
              >
                Retry loading tags
              </button>
            </div>
          ) : selector.tags.length === 0 ? (
            <p className="media-tag-empty">No tags available to assign.</p>
          ) : (
            <ul className="media-tag-options">
              {selector.tags.map((tag) => (
                <li key={tag.id}>
                  <label className="media-tag-checkbox">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(tag.id)}
                      onChange={() => toggleTag(tag.id)}
                      disabled={pending || selector.pending}
                      aria-label={`Assign tag ${tag.name}`}
                    />
                    <span>{tag.name}</span>{" "}
                    <span className="media-tag-count">
                      {countLabel(tag.referenceCount)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="media-tag-pagination">
            <button
              type="button"
              className="btn btn-outline"
              disabled={pending || selector.pending || selector.offset === 0}
              onClick={() =>
                void selector.load(
                  selector.queryInput,
                  Math.max(0, selector.offset - selector.limit),
                )
              }
            >
              Previous tags
            </button>
            <span className="media-tag-range">
              {rangeLabel(selector.offset, selector.tags.length, selector.total)}
            </span>
            <button
              type="button"
              className="btn btn-outline"
              disabled={
                pending ||
                selector.pending ||
                selector.offset + selector.limit >= selector.total
              }
              onClick={() =>
                void selector.load(
                  selector.queryInput,
                  selector.offset + selector.limit,
                )
              }
            >
              Next tags
            </button>
          </div>
          <div className="media-tag-actions">
            <button
              type="button"
              className="btn btn-outline"
              disabled={pending || selector.pending}
              onClick={() => void save()}
            >
              {pending ? "Saving…" : "Save tags"}
            </button>
            <button
              type="button"
              className="btn btn-outline"
              disabled={pending}
              onClick={() => {
                setSelectedIds(savedTags.map((tag) => tag.id));
                setOpen(false);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
