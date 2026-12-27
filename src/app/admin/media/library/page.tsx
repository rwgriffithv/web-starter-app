import Link from "next/link";
import { Header } from "@/components/header";
import { LibraryUploader } from "@/components/library-uploader";
import {
  MediaLibraryGrid,
  type MediaLibraryCardView,
} from "@/components/media-library-grid";
import { MediaTagEditor, MediaTagFilter } from "@/components/media-tag-editor";
import { getSessionToken } from "@/lib/auth";
import {
  MEDIA_LIBRARY_PAGE_SIZE,
  MEDIA_TAG_ID_PATTERN,
  MEDIA_TAG_PAGE_SIZE,
  type MediaTagPageView,
} from "@/lib/media-admin-types";
import {
  getLibraryManifests,
  getLibraryTag,
  listLibraryPage,
  listLibraryTags,
  type LibraryItem,
  type LibraryPage,
} from "@/lib/media-library";
import {
  mediaServiceErrorCode,
  MediaServiceError,
  type MediaManifest,
  type MediaTag,
} from "@/lib/media-client";
import {
  buildMediaDelivery,
  mediaDerivativeBadge,
  mediaFileUrl,
  type MediaDeliveryView,
  type MediaUrlScope,
} from "@/lib/media-delivery";
import { logServerFailure } from "@/lib/observability";
import { privateLibraryAccess } from "@/lib/private-media";
import { uploadMaxParallel } from "@/lib/upload-limits";
import { deleteLibraryItemAction } from "./actions";
import {
  libraryClearFiltersHref,
  libraryClearTagHref,
  libraryHref,
  libraryPageHref,
  libraryTabHref,
  parseLibraryUrlState,
} from "./params";

const CARD_SIZES = "(max-width: 640px) 100vw, 14rem";

function kindLabel(manifest: MediaManifest | null, item: LibraryItem): string {
  return manifest ? `${manifest.kind} · ${manifest.mime}` : item.ext;
}

interface AdminMediaLibraryPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AdminMediaLibraryPage({
  searchParams,
}: AdminMediaLibraryPageProps = {}) {
  const state = parseLibraryUrlState((await searchParams) ?? {});
  const maxParallel = uploadMaxParallel();

  let activeTag: MediaTag | null = null;
  let tagFilterUnavailable = false;
  if (state.tag !== "") {
    if (!MEDIA_TAG_ID_PATTERN.test(state.tag)) {
      tagFilterUnavailable = true;
    } else {
      try {
        activeTag = await getLibraryTag(state.tag);
        if (!activeTag) tagFilterUnavailable = true;
      } catch (error) {
        logServerFailure("library tag filter", error);
        tagFilterUnavailable = true;
      }
    }
  }

  let libraryPage: LibraryPage | null = null;
  let listError: string | null = null;
  if (!tagFilterUnavailable) {
    try {
      libraryPage = await listLibraryPage({
        visibility: state.visibility,
        limit: MEDIA_LIBRARY_PAGE_SIZE,
        offset: state.offset,
        ...(state.q === "" ? {} : { q: state.q }),
        ...(activeTag ? { tag: activeTag.id } : {}),
      });
    } catch (error) {
      const code =
        error instanceof MediaServiceError ? mediaServiceErrorCode(error) : null;
      if (code === "invalid_query") {
        listError =
          "The search query is invalid. Use at most 128 characters without control characters.";
      } else if (code === "invalid_tag_id") {
        tagFilterUnavailable = true;
      } else {
        logServerFailure("library listing", error);
        listError = "The media library is unavailable right now. Try again shortly.";
      }
    }
  }

  let tagPage: MediaTagPageView | null = null;
  let tagsUnavailable = false;
  try {
    const page = await listLibraryTags({
      limit: MEDIA_TAG_PAGE_SIZE,
      offset: 0,
    });
    tagPage = {
      items: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
    };
  } catch (error) {
    logServerFailure("library tag listing", error);
    tagsUnavailable = true;
  }

  const items = libraryPage?.items ?? [];
  const total = libraryPage?.total ?? 0;
  const offset = libraryPage?.offset ?? 0;
  const limit = libraryPage?.limit ?? MEDIA_LIBRARY_PAGE_SIZE;
  const manifests = await getLibraryManifests(items);

  let urlScope: MediaUrlScope | null;
  if (state.visibility === "public") {
    urlScope = { visibility: "public" };
  } else {
    const access = await privateLibraryAccess(await getSessionToken());
    urlScope = access
      ? { visibility: "private", capability: access.capability }
      : null;
  }

  const cards: MediaLibraryCardView[] = items.map((item) => {
    const manifest = manifests.get(item.mediaId) ?? null;
    const scope = urlScope;
    const view: MediaDeliveryView | null =
      manifest && scope
        ? buildMediaDelivery(manifest, {
            fileUrl: (file) => mediaFileUrl(scope, item.mediaId, file),
            sizes: CARD_SIZES,
            alt: item.originalName,
          })
        : null;
    return {
      key: item.key,
      mediaId: item.mediaId,
      originalName: item.originalName,
      kindLabel: kindLabel(manifest, item),
      badge: mediaDerivativeBadge(view),
      view,
      visibility: item.visibility,
      tags: item.tags.map((tag) => ({ id: tag.id, name: tag.name })),
    };
  });

  const visibilityLabel = state.visibility === "public" ? "Public" : "Private";
  const activeFilters = state.q !== "" || activeTag !== null;
  const pastEnd = libraryPage !== null && items.length === 0 && offset > 0;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + items.length);
  const hasPrevious = offset > 0;
  const hasNext = offset + limit < total;

  return (
    <>
      <Header
        title="Media Library"
        description="Browse Public and Private library entries, upload with a bounded media_upload capability, search by filename or tag, and manage namespace-scoped tags."
      />
      <p style={{ marginBottom: "1rem", fontSize: "0.85rem" }}>
        <Link href="/admin/media">← Back to media</Link>
      </p>

      <nav className="media-library-tabs" aria-label="Library visibility">
        <Link
          href={libraryTabHref(state, "private")}
          className="media-library-tab"
          aria-current={state.visibility === "private" ? "page" : undefined}
        >
          Private
        </Link>
        <Link
          href={libraryTabHref(state, "public")}
          className="media-library-tab"
          aria-current={state.visibility === "public" ? "page" : undefined}
        >
          Public
        </Link>
      </nav>
      <p className="media-library-context">
        Active tab: <strong>{visibilityLabel}</strong> library.{" "}
        {state.visibility === "public"
          ? "Public cards use public delivery URLs and do not receive a private capability."
          : "Private cards share one short-lived media_read_namespace capability."}
      </p>

      <form className="media-library-filters" method="get" action="/admin/media/library">
        {state.visibility === "public" && (
          <input type="hidden" name="visibility" value="public" />
        )}
        {state.tag !== "" && <input type="hidden" name="tag" value={state.tag} />}
        <label htmlFor="library-filename-search">Search filename</label>
        <input
          id="library-filename-search"
          type="search"
          name="q"
          defaultValue={state.q}
        />
        <button type="submit" className="btn btn-outline">
          Search
        </button>
        {(state.q !== "" || state.tag !== "") && (
          <Link href={libraryClearFiltersHref(state)} className="btn btn-outline">
            Clear filters
          </Link>
        )}
      </form>

      {state.tag !== "" && tagFilterUnavailable && (
        <p className="media-library-filter-unavailable" role="alert">
          The selected tag filter is unavailable or no longer exists.{" "}
          <Link href={libraryClearTagHref(state)}>Clear tag filter</Link>
        </p>
      )}
      {state.tag !== "" && activeTag && (
        <p className="media-library-active-tag">
          Active tag filter: <strong>{activeTag.name}</strong> (
          {activeTag.referenceCount} namespace-wide live reference
          {activeTag.referenceCount === 1 ? "" : "s"}){" "}
          <Link href={libraryClearTagHref(state)}>Clear tag filter</Link>
        </p>
      )}

      <MediaTagFilter
        visibility={state.visibility}
        q={state.q}
        selectedTagId={state.tag}
        initialTags={tagPage?.items ?? []}
        initialTotal={tagPage?.total ?? 0}
        initialLimit={tagPage?.limit ?? MEDIA_TAG_PAGE_SIZE}
        unavailable={tagsUnavailable}
      />

      <MediaTagEditor
        initialTags={tagPage?.items ?? []}
        initialTotal={tagPage?.total ?? 0}
        initialLimit={tagPage?.limit ?? MEDIA_TAG_PAGE_SIZE}
        unavailable={tagsUnavailable}
      />

      <section className="media-library-upload" aria-labelledby="media-library-upload-heading">
        <h3 id="media-library-upload-heading">Upload to {visibilityLabel} library</h3>
        <p className="media-tag-help">
          Uploads mint a <code>media_upload</code> capability for this tab&apos;s visibility
          only; finalize verifies the immutable asset visibility and allowed library kinds.
        </p>
        <LibraryUploader visibility={state.visibility} maxParallel={maxParallel} />
      </section>

      {!tagFilterUnavailable &&
        (listError ? (
          <div className="media-library-unavailable" role="alert">
            <p>{listError}</p>
            {(state.q !== "" || state.tag !== "") && (
              <Link href={libraryClearFiltersHref(state)}>Clear filters</Link>
            )}
          </div>
        ) : libraryPage ? (
          <>
            {pastEnd ? (
              <div className="media-library-empty">
                <p>
                  No library entries are available at offset {offset} (total {total}).
                </p>
                <Link href={libraryHref({ ...state, offset: 0 })}>Back to first page</Link>
              </div>
            ) : items.length === 0 ? (
              <div className="media-library-empty">
                {activeFilters ? (
                  <>
                    <p>No matches for the active filters in the {visibilityLabel} library.</p>
                    <Link href={libraryClearFiltersHref(state)}>Clear filters</Link>
                  </>
                ) : state.visibility === "public" ? (
                  <p>
                    No public library entries yet. Upload an image, video, or audio file
                    above to add one for public targets.
                  </p>
                ) : (
                  <p>
                    No private library entries yet. Upload an image, video, or audio file
                    above to add one for private targets.
                  </p>
                )}
              </div>
            ) : (
              <MediaLibraryGrid
                cards={cards}
                sizes={CARD_SIZES}
                urlScope={urlScope}
                deleteAction={deleteLibraryItemAction}
                initialTags={tagPage?.items ?? []}
                initialTagTotal={tagPage?.total ?? 0}
                initialTagLimit={tagPage?.limit ?? MEDIA_TAG_PAGE_SIZE}
              />
            )}
            <nav className="media-library-pagination" aria-label="Library pagination">
              {hasPrevious ? (
                <Link
                  href={libraryPageHref(state, Math.max(0, offset - limit))}
                  className="btn btn-outline"
                >
                  Previous
                </Link>
              ) : (
                <span className="btn btn-outline" aria-disabled="true">
                  Previous
                </span>
              )}
              <span className="media-library-range">
                Page offset {offset} · Showing {from}–{to} of {total} {visibilityLabel.toLowerCase()} library entries
              </span>
              {hasNext ? (
                <Link
                  href={libraryPageHref(state, offset + limit)}
                  className="btn btn-outline"
                >
                  Next
                </Link>
              ) : (
                <span className="btn btn-outline" aria-disabled="true">
                  Next
                </span>
              )}
            </nav>
          </>
        ) : null)}
    </>
  );
}
