"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import {
  browseMediaPickerAction,
  listMediaPickerTagsAction,
  reconcileMediaPickerUploadAction,
  selectMediaPickerAction,
} from "@/app/admin/media/actions";
import {
  MEDIA_PICKER_ALLOWED_KINDS,
  MEDIA_PICKER_PAGE_SIZE,
  MEDIA_PICKER_TAG_PAGE_SIZE,
  MEDIA_PICKER_TARGET_VISIBILITY,
  type MediaPickerBrowseInput,
  type MediaPickerBrowseItem,
  type MediaPickerBrowseResult,
  type MediaPickerTagOption,
  type MediaPickerTagPage,
  type MediaPickerTarget,
} from "@/lib/media-admin-types";
import type { MediaKind } from "@/lib/media-manifest";

const TARGET_TITLE: Record<MediaPickerTarget, string> = {
  home: "Home Page Background",
  admin: "Admin Background",
};

const FRIENDLY_VISIBILITY: Record<MediaPickerTarget, string> = {
  home: "Public",
  admin: "Private",
};

const GIF_REJECTED =
  "GIF is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
const SVG_REJECTED =
  "SVG is not supported. Use PNG, JPEG, WebP, or AVIF for images, or MP4, WebM, or MOV for video.";
const UNSUPPORTED_TYPE = "Only images and videos are allowed.";

function codeFromPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || !("error" in payload)) return null;
  const raw = (payload as { error?: unknown }).error;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function friendlyFinalizeError(code: string | null): string {
  switch (code) {
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "cross_origin_request":
      return "The request was rejected.";
    case "asset_not_found":
      return "The uploaded media is no longer available.";
    case "invalid_asset":
      return "The uploaded media does not match this target.";
    case "asset_already_referenced":
      return "That media asset is already referenced.";
    case "invalid_tags":
    case "invalid_tag_id":
    case "too_many_tags":
      return "The selected tags are invalid or no longer available.";
    case "rate_limited":
      return "Too many requests. Try again later.";
    case "finalize_failed":
    case "invalid_visibility":
      return "Publishing the upload failed. Try again.";
    default:
      return "Publishing the upload failed. Try again.";
  }
}

function selectionErrorMessage(error: string | undefined): string {
  return error ?? "Could not select the media item.";
}

function friendlyUploadFailure(value: string | null): string | null {
  switch (value) {
    case null:
      return null;
    case "unauthorized":
      return "Your session expired. Sign in again and retry.";
    case "cross_origin_request":
      return "The request was rejected.";
    case "invalid_target":
      return "The upload target is invalid.";
    case "missing_body":
      return "The file could not be read. Select it again.";
    case "upload_failed":
      return "Upload failed. Try again.";
    default:
      return value;
  }
}

export interface PickerTagPageState {
  items: MediaPickerTagOption[];
  total: number;
  limit: number;
  offset: number;
}

export interface MediaPickerProps {
  target: MediaPickerTarget;
  accept: string;
  initialBrowse?: MediaPickerBrowseResult | null;
  initialBrowseUnavailable?: boolean;
  initialTags?: MediaPickerTagPage | null;
  initialTagsUnavailable?: boolean;
}

interface PageState {
  items: MediaPickerTagOption[];
  total: number;
  limit: number;
  offset: number;
}

function initialTagPage(initial: MediaPickerTagPage | null | undefined): PageState {
  return {
    items: initial?.items ?? [],
    total: initial?.total ?? 0,
    limit: initial?.limit ?? MEDIA_PICKER_TAG_PAGE_SIZE,
    offset: initial?.offset ?? 0,
  };
}

function usePickerTagPage(
  initialTags: MediaPickerTagPage | null | undefined,
  initiallyUnavailable: boolean,
) {
  const [page, setPage] = useState<PageState>(() => initialTagPage(initialTags));
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(initiallyUnavailable);

  async function load(nextQuery: string, nextOffset: number): Promise<void> {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await listMediaPickerTagsAction({
        offset: nextOffset,
        limit: page.limit,
        ...(nextQuery === "" ? {} : { q: nextQuery }),
      });
      if (!result.success || !result.data) {
        setError(result.error ?? "Could not load tags.");
        return;
      }
      setPage({
        items: result.data.items,
        total: result.data.total,
        limit: result.data.limit,
        offset: result.data.offset,
      });
      setUnavailable(false);
    } catch {
      setError("Could not load tags. Try again.");
    } finally {
      setPending(false);
    }
  }

  return { page, query, setQuery, pending, error, unavailable, load };
}

interface PickerTagControlsProps {
  initialTags: MediaPickerTagPage | null | undefined;
  initialTagsUnavailable: boolean;
  selectedTagIds: string[];
  onToggle: (tagId: string) => void;
  label: string;
  legend: string;
  disabled?: boolean;
}

function PickerUploadTagControls({
  initialTags,
  initialTagsUnavailable,
  selectedTagIds,
  onToggle,
  label,
  legend,
  disabled = false,
}: PickerTagControlsProps) {
  const id = useId();
  const tags = usePickerTagPage(initialTags, initialTagsUnavailable);
  return (
    <fieldset className="media-picker-tags" aria-label={legend}>
      <legend>{legend}</legend>
      <p className="media-tag-help">
        Selected tags apply to the new library entry; the background target itself is
        written without tags.
      </p>
      <form
        className="media-tag-search"
        onSubmit={(event) => {
          event.preventDefault();
          void tags.load(tags.query, 0);
        }}
      >
        <label htmlFor={`${id}-search`}>Search {label} tags</label>
        <input
          id={`${id}-search`}
          type="search"
          value={tags.query}
          onChange={(event) => tags.setQuery(event.target.value)}
          disabled={tags.pending}
          aria-label={`Search tags for new ${label} upload`}
        />
        <button type="submit" className="btn btn-outline" disabled={tags.pending}>
          Search tags
        </button>
      </form>
      {tags.error && (
        <p className="media-tag-error" role="alert">
          {tags.error}
        </p>
      )}
      {tags.unavailable && tags.page.items.length === 0 ? (
        <div className="media-tag-unavailable" role="status">
          <p>Tag options are unavailable right now.</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={tags.pending}
            onClick={() => void tags.load("", 0)}
          >
            Retry loading tags
          </button>
        </div>
      ) : tags.page.items.length === 0 ? (
        <p className="media-tag-empty">No tags available.</p>
      ) : (
        <ul className="media-tag-options">
          {tags.page.items.map((tag) => (
            <li key={tag.id}>
              <label className="media-tag-checkbox">
                <input
                  type="checkbox"
                  checked={selectedTagIds.includes(tag.id)}
                  onChange={() => onToggle(tag.id)}
                  disabled={disabled || tags.pending}
                  aria-label={`Tag ${tag.name} for new ${label} upload`}
                />
                <span>{tag.name}</span>{" "}
                <span className="media-tag-count">
                  {tag.referenceCount} namespace-wide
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
          disabled={tags.pending || tags.page.offset === 0}
          onClick={() =>
            void tags.load(
              tags.query,
              Math.max(0, tags.page.offset - tags.page.limit),
            )
          }
        >
          Previous tags
        </button>
        <span className="media-tag-range">
          {tags.page.total === 0
            ? "Showing 0 of 0 tags"
            : `Showing ${tags.page.offset + 1}–${Math.min(
                tags.page.total,
                tags.page.offset + tags.page.items.length,
              )} of ${tags.page.total} tags`}
        </span>
        <button
          type="button"
          className="btn btn-outline"
          disabled={
            tags.pending || tags.page.offset + tags.page.limit >= tags.page.total
          }
          onClick={() =>
            void tags.load(tags.query, tags.page.offset + tags.page.limit)
          }
        >
          Next tags
        </button>
      </div>
    </fieldset>
  );
}

interface PickerTagFilterControlsProps {
  initialTags: MediaPickerTagPage | null | undefined;
  initialTagsUnavailable: boolean;
  selectedTagId: string;
  onSelect: (tagId: string, name: string) => void;
  disabled?: boolean;
}

function PickerTagFilterControls({
  initialTags,
  initialTagsUnavailable,
  selectedTagId,
  onSelect,
  disabled = false,
}: PickerTagFilterControlsProps) {
  const id = useId();
  const tags = usePickerTagPage(initialTags, initialTagsUnavailable);
  return (
    <fieldset
      className="media-tag-filter"
      aria-label="Filter browse items by tag"
      disabled={disabled || tags.pending}
    >
      <legend>Tag filter</legend>
      <form
        className="media-tag-search"
        onSubmit={(event) => {
          event.preventDefault();
          void tags.load(tags.query, 0);
        }}
      >
        <label htmlFor={`${id}-search`}>Search browse tags</label>
        <input
          id={`${id}-search`}
          type="search"
          value={tags.query}
          onChange={(event) => tags.setQuery(event.target.value)}
          disabled={tags.pending}
          aria-label="Search tags to filter browse"
        />
        <button type="submit" className="btn btn-outline" disabled={tags.pending}>
          Search tags
        </button>
      </form>
      {tags.error && (
        <p className="media-tag-error" role="alert">
          {tags.error}
        </p>
      )}
      {tags.unavailable && tags.page.items.length === 0 ? (
        <div className="media-tag-unavailable" role="status">
          <p>Tag options are unavailable right now.</p>
          <button
            type="button"
            className="btn btn-outline"
            disabled={tags.pending}
            onClick={() => void tags.load("", 0)}
          >
            Retry loading tags
          </button>
        </div>
      ) : tags.page.items.length === 0 ? (
        <p className="media-tag-empty">No tags available.</p>
      ) : (
        <ul className="media-tag-options">
          {tags.page.items.map((tag) => (
            <li key={tag.id}>
              <button
                type="button"
                className="media-tag-option"
                aria-pressed={tag.id === selectedTagId}
                disabled={tags.pending || disabled}
                onClick={() => onSelect(tag.id, tag.name)}
              >
                <span>{tag.name}</span>{" "}
                <span className="media-tag-count">
                  {tag.referenceCount} namespace-wide
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="media-tag-pagination">
        <button
          type="button"
          className="btn btn-outline"
          disabled={tags.pending || tags.page.offset === 0}
          onClick={() =>
            void tags.load(
              tags.query,
              Math.max(0, tags.page.offset - tags.page.limit),
            )
          }
        >
          Previous tags
        </button>
        <span className="media-tag-range">
          {tags.page.total === 0
            ? "Showing 0 of 0 tags"
            : `Showing ${tags.page.offset + 1}–${Math.min(
                tags.page.total,
                tags.page.offset + tags.page.items.length,
              )} of ${tags.page.total} tags`}
        </span>
        <button
          type="button"
          className="btn btn-outline"
          disabled={
            tags.pending || tags.page.offset + tags.page.limit >= tags.page.total
          }
          onClick={() =>
            void tags.load(tags.query, tags.page.offset + tags.page.limit)
          }
        >
          Next tags
        </button>
      </div>
    </fieldset>
  );
}

/**
 * Reusable Upload/Browse media picker. Server Components pass the target and
 * initial bounded browse/tag reads; client interactions call the route-local
 * Server Actions and the existing streaming upload/finalize route handlers.
 */
export function MediaPicker({
  target,
  accept,
  initialBrowse = null,
  initialBrowseUnavailable = false,
  initialTags = null,
  initialTagsUnavailable = false,
}: MediaPickerProps) {
  const router = useRouter();
  const [tab, setTab] = useState<"upload" | "browse">("upload");
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const [uploadState, setUploadState] = useState<"idle" | "uploading" | "finalizing" | "error" | "done">(
    "idle",
  );
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadTagIds, setUploadTagIds] = useState<string[]>([]);
  const uploadPending = uploadState === "uploading" || uploadState === "finalizing";

  const [browse, setBrowse] = useState<MediaPickerBrowseResult | null>(initialBrowse);
  const [browsePending, setBrowsePending] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(
    initialBrowseUnavailable ? "Library media is unavailable right now." : null,
  );
  const [browseQueryInput, setBrowseQueryInput] = useState("");
  const [browseTagId, setBrowseTagId] = useState("");
  const [browseTagName, setBrowseTagName] = useState<string | null>(null);
  const [browseKinds, setBrowseKinds] = useState<MediaKind[]>([...MEDIA_PICKER_ALLOWED_KINDS]);
  const [appliedFilters, setAppliedFilters] = useState<{
    q: string;
    tag: string;
    kinds: MediaKind[];
  }>({ q: "", tag: "", kinds: [...MEDIA_PICKER_ALLOWED_KINDS] });
  const [selectionPending, setSelectionPending] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const pending = uploadPending || browsePending || selectionPending;

  async function reconcileUpload(assetId: string, tagIds: string[]): Promise<boolean> {
    try {
      const result = await reconcileMediaPickerUploadAction({ assetId, target, tagIds });
      return result.success;
    } catch {
      return false;
    }
  }

  async function finalizeUpload(assetId: string): Promise<void> {
    setUploadState("finalizing");
    setUploadError(null);
    setUploadNotice(null);
    const tagIds = [...uploadTagIds];
    let shouldRefresh = false;
    try {
      const response = await fetch("/api/admin/media/finalize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ assetId, target, tagIds }),
        signal: AbortSignal.timeout(30_000),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.ok) {
        setUploadState("done");
        setUploadProgress(0);
        setUploadTagIds([]);
        setUploadNotice("Upload complete.");
        shouldRefresh = true;
        return;
      }
      const code = codeFromPayload(payload);
      if (response.status === 504 || code === "finalize_timeout") {
        const confirmed = await reconcileUpload(assetId, tagIds);
        if (confirmed) {
          setUploadState("done");
          setUploadProgress(0);
          setUploadTagIds([]);
          setUploadNotice("Upload complete.");
          shouldRefresh = true;
          return;
        }
        setUploadState("error");
        setUploadProgress(0);
        setUploadError(
          "The upload timed out and could not be confirmed. Refresh to check before retrying.",
        );
        shouldRefresh = true;
        return;
      }
      setUploadState("error");
      setUploadProgress(0);
      setUploadError(friendlyFinalizeError(code));
    } catch {
      const confirmed = await reconcileUpload(assetId, tagIds);
      if (confirmed) {
        setUploadState("done");
        setUploadProgress(0);
        setUploadTagIds([]);
        setUploadNotice("Upload complete.");
        shouldRefresh = true;
        return;
      }
      setUploadState("error");
      setUploadProgress(0);
      setUploadError(
        "The upload could not be confirmed. Refresh to check before retrying.",
      );
      shouldRefresh = true;
    } finally {
      if (shouldRefresh) router.refresh();
    }
  }

  function startUpload(file: File): void {
    if (pending) return;
    if (file.type === "image/gif") {
      setUploadState("error");
      setUploadError(GIF_REJECTED);
      return;
    }
    if (file.type === "image/svg+xml") {
      setUploadState("error");
      setUploadError(SVG_REJECTED);
      return;
    }
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      setUploadState("error");
      setUploadError(UNSUPPORTED_TYPE);
      return;
    }
    setUploadState("uploading");
    setUploadProgress(0);
    setUploadError(null);
    setUploadNotice(null);

    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/admin/media/upload?target=${target}&filename=${encodeURIComponent(file.name)}`,
    );
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.timeout = 10 * 60_000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let assetId: string | null = null;
        try {
          const parsed: unknown = JSON.parse(xhr.responseText);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "assetId" in parsed &&
            typeof (parsed as { assetId?: unknown }).assetId === "string"
          ) {
            assetId = (parsed as { assetId: string }).assetId;
          }
        } catch {
          assetId = null;
        }
        if (!assetId) {
          setUploadState("error");
          setUploadProgress(0);
          setUploadError("The media service did not return the created asset.");
          return;
        }
        void finalizeUpload(assetId);
        return;
      }
      let message = `Upload failed (${xhr.status})`;
      try {
        const parsed: unknown = JSON.parse(xhr.responseText);
        const friendly = friendlyUploadFailure(codeFromPayload(parsed));
        if (friendly) message = friendly;
      } catch {
        // Keep the status fallback.
      }
      setUploadState("error");
      setUploadProgress(0);
      setUploadError(message);
    };
    xhr.onerror = () => {
      setUploadState("error");
      setUploadProgress(0);
      setUploadError("Network error while uploading.");
    };
    xhr.ontimeout = () => {
      setUploadState("error");
      setUploadProgress(0);
      setUploadError(
        "The media service did not respond in time. The upload may have completed; refresh to check.",
      );
    };
    xhr.send(file);
  }

  async function loadBrowse(params: {
    q: string;
    tag: string;
    kinds: MediaKind[];
    offset: number;
  }): Promise<void> {
    if (browsePending || selectionPending) return;
    if (params.kinds.length === 0) {
      setBrowseError("Select at least one media kind.");
      return;
    }
    setBrowsePending(true);
    setBrowseError(null);
    setSelectionError(null);
    setSelectionNotice(null);
    try {
      const input: MediaPickerBrowseInput = {
        target,
        kinds: params.kinds,
        offset: params.offset,
        limit: MEDIA_PICKER_PAGE_SIZE,
        ...(params.q === "" ? {} : { q: params.q }),
        ...(params.tag === "" ? {} : { tag: params.tag }),
      };
      const result = await browseMediaPickerAction(input);
      if (!result.success || !result.data) {
        setBrowseError(result.error ?? "Could not load media items.");
        setBrowse(null);
        return;
      }
      setBrowse(result.data);
      setAppliedFilters({ q: params.q, tag: params.tag, kinds: params.kinds });
    } catch {
      setBrowseError("Could not load media items.");
      setBrowse(null);
    } finally {
      setBrowsePending(false);
    }
  }

  async function selectItem(item: MediaPickerBrowseItem): Promise<void> {
    if (pending) return;
    setSelectionPending(true);
    setSelectionError(null);
    setSelectionNotice(null);
    try {
      const result = await selectMediaPickerAction({
        assetId: item.assetId,
        target,
      });
      if (!result.success) {
        setSelectionError(selectionErrorMessage(result.error));
        return;
      }
      setSelectionNotice(`Selected ${item.originalName}.`);
      router.refresh();
    } catch {
      setSelectionError("Could not select the media item.");
    } finally {
      setSelectionPending(false);
    }
  }

  function clearBrowseFilters(): void {
    setBrowseQueryInput("");
    setBrowseTagId("");
    setBrowseTagName(null);
    setBrowseKinds([...MEDIA_PICKER_ALLOWED_KINDS]);
    void loadBrowse({ q: "", tag: "", kinds: [...MEDIA_PICKER_ALLOWED_KINDS], offset: 0 });
  }

  const title = TARGET_TITLE[target];
  const visibilityLabel = FRIENDLY_VISIBILITY[target];
  const visibility = MEDIA_PICKER_TARGET_VISIBILITY[target];
  const tabId = useId();
  const uploadPanelId = `${tabId}-upload`;
  const browsePanelId = `${tabId}-browse`;

  const browseItems = browse?.items ?? [];
  const browseTotal = browse?.total ?? 0;
  const browseOffset = browse?.offset ?? 0;
  const browseLimit = browse?.limit ?? MEDIA_PICKER_PAGE_SIZE;
  const hasActiveBrowseFilters =
    appliedFilters.q !== "" || appliedFilters.tag !== "" || browseTagId !== "";

  return (
    <div className="media-picker" data-target={target} data-visibility={visibility}>
      <p className="media-picker-context">
        Target: <strong>{title}</strong> · Visibility: <strong>{visibilityLabel}</strong>
      </p>
      <div
        className="media-picker-tabs"
        role="tablist"
        aria-label={`${title} media picker`}
      >
        <button
          type="button"
          role="tab"
          id={`${tabId}-tab-upload`}
          aria-selected={tab === "upload"}
          aria-controls={uploadPanelId}
          className="media-picker-tab"
          disabled={uploadPending}
          onClick={() => setTab("upload")}
        >
          Upload
        </button>
        <button
          type="button"
          role="tab"
          id={`${tabId}-tab-browse`}
          aria-selected={tab === "browse"}
          aria-controls={browsePanelId}
          className="media-picker-tab"
          disabled={uploadPending}
          onClick={() => setTab("browse")}
        >
          Browse
        </button>
      </div>

      {tab === "upload" ? (
        <div
          role="tabpanel"
          id={uploadPanelId}
          aria-labelledby={`${tabId}-tab-upload`}
          className="media-picker-panel"
        >
          <p className="media-picker-hint">
            Upload an image or video for this {visibilityLabel.toLowerCase()} target. The
            file first becomes a same-visibility library entry, then the background
            reference is updated; the old background stays if publishing fails.
          </p>
          <div className="media-picker-upload">
            <label htmlFor={`${tabId}-file`}>Select image or video</label>
            <input
              ref={uploadInputRef}
              id={`${tabId}-file`}
              type="file"
              accept={accept}
              disabled={uploadPending || selectionPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) startUpload(file);
              }}
            />
            {uploadState === "uploading" && (
              <p className="media-picker-status" role="status">
                Uploading… {uploadProgress}%
              </p>
            )}
            {uploadState === "finalizing" && (
              <p className="media-picker-status" role="status">
                Publishing…
              </p>
            )}
            {uploadState === "done" && uploadNotice && (
              <p className="media-picker-status media-picker-success" role="status">
                {uploadNotice}
              </p>
            )}
            {uploadState === "error" && uploadError && (
              <p className="media-picker-error" role="alert">
                {uploadError}
              </p>
            )}
          </div>
          <PickerUploadTagControls
            initialTags={initialTags}
            initialTagsUnavailable={initialTagsUnavailable}
            selectedTagIds={uploadTagIds}
            onToggle={(tagId) =>
              setUploadTagIds((current) =>
                current.includes(tagId)
                  ? current.filter((id) => id !== tagId)
                  : [...current, tagId],
              )
            }
            label={title}
            legend="Tags for the new library entry"
            disabled={pending}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id={browsePanelId}
          aria-labelledby={`${tabId}-tab-browse`}
          className="media-picker-panel"
        >
          <p className="media-picker-hint">
            Choose from {visibilityLabel.toLowerCase()} library media allowed for {title}
            {" "}(image or video). Selecting updates only the target reference; it never
            changes asset visibility.
          </p>
          <form
            className="media-picker-search"
            onSubmit={(event) => {
              event.preventDefault();
              void loadBrowse({
                q: browseQueryInput,
                tag: browseTagId,
                kinds: browseKinds,
                offset: 0,
              });
            }}
          >
            <label htmlFor={`${tabId}-browse-q`}>Search by filename</label>
            <input
              id={`${tabId}-browse-q`}
              type="search"
              value={browseQueryInput}
              onChange={(event) => setBrowseQueryInput(event.target.value)}
              disabled={browsePending || selectionPending}
              aria-label={`Search ${visibilityLabel.toLowerCase()} media filenames`}
            />
            <fieldset className="media-picker-kinds" aria-label="Media kinds">
              <legend>Media kinds</legend>
              {MEDIA_PICKER_ALLOWED_KINDS.map((kind) => (
                <label key={kind} className="media-tag-checkbox">
                  <input
                    type="checkbox"
                    checked={browseKinds.includes(kind)}
                    disabled={browsePending || selectionPending}
                    onChange={() =>
                      setBrowseKinds((current) =>
                        current.includes(kind)
                          ? current.filter((item) => item !== kind)
                          : [...current, kind],
                      )
                    }
                    aria-label={`Include ${kind} media`}
                  />
                  <span>{kind}</span>
                </label>
              ))}
            </fieldset>
            <button
              type="submit"
              className="btn btn-outline"
              disabled={browsePending || selectionPending}
            >
              {browsePending ? "Searching…" : "Search"}
            </button>
            {hasActiveBrowseFilters && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={browsePending || selectionPending}
                onClick={clearBrowseFilters}
              >
                Clear filters
              </button>
            )}
          </form>

          <PickerTagFilterControls
            initialTags={initialTags}
            initialTagsUnavailable={initialTagsUnavailable}
            selectedTagId={browseTagId}
            disabled={pending}
            onSelect={(tagId, name) => {
              if (pending) return;
              setBrowseTagId(tagId);
              setBrowseTagName(name);
              void loadBrowse({
                q: browseQueryInput,
                tag: tagId,
                kinds: browseKinds,
                offset: 0,
              });
            }}
          />
          {browseTagId !== "" && (
            <p className="media-picker-active-filter">
              Active tag filter: <strong>{browseTagName ?? browseTagId}</strong>{" "}
              <button
                type="button"
                className="btn btn-outline"
                disabled={browsePending || selectionPending}
                onClick={() => {
                  setBrowseTagId("");
                  setBrowseTagName(null);
                  void loadBrowse({
                    q: browseQueryInput,
                    tag: "",
                    kinds: browseKinds,
                    offset: 0,
                  });
                }}
              >
                Clear tag filter
              </button>
            </p>
          )}

          {browseError && (
            <div className="media-picker-unavailable" role="alert">
              <p>{browseError}</p>
              <button
                type="button"
                className="btn btn-outline"
                disabled={browsePending || selectionPending}
                onClick={() =>
                  void loadBrowse({
                    q: browseQueryInput,
                    tag: browseTagId,
                    kinds: browseKinds,
                    offset: browse ? browse.offset : 0,
                  })
                }
              >
                Retry loading media
              </button>
            </div>
          )}
          {selectionError && (
            <p className="media-picker-error" role="alert">
              {selectionError}
            </p>
          )}
          {selectionNotice && (
            <p className="media-picker-status media-picker-success" role="status">
              {selectionNotice}
            </p>
          )}

          {browse === null ? (
            !browseError && (
              <p className="media-picker-empty">No library media loaded.</p>
            )
          ) : browseItems.length === 0 ? (
            <p className="media-picker-empty">
              {hasActiveBrowseFilters
                ? "No matches for the active filters."
                : "No library items are available for this target visibility. Upload one from the Upload tab first."}
            </p>
          ) : (
            <ul className="media-picker-items">
              {browseItems.map((item) => (
                <li key={item.key} className="media-picker-item">
                  <div className="media-picker-item-info">
                    <strong>{item.originalName}</strong>
                    <span className="media-tag-count">
                      {item.kind} · {item.visibility === "public" ? "Public" : "Private"}
                    </span>
                    {item.tags.length > 0 && (
                      <span className="media-picker-item-tags">
                        {item.tags.map((tag) => tag.name).join(", ")}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={pending}
                    aria-label={`Select ${item.originalName}`}
                    onClick={() => void selectItem(item)}
                  >
                    {selectionPending ? "Selecting…" : "Select"}
                  </button>
                </li>
              ))}
            </ul>
          )}

          {browse !== null && (
            <div className="media-picker-pagination">
              <button
                type="button"
                className="btn btn-outline"
                disabled={browsePending || selectionPending || browseOffset === 0}
                onClick={() =>
                  void loadBrowse({
                    q: appliedFilters.q,
                    tag: appliedFilters.tag,
                    kinds: appliedFilters.kinds,
                    offset: Math.max(0, browseOffset - browseLimit),
                  })
                }
              >
                Previous
              </button>
              <span className="media-tag-range">
                {browseTotal === 0
                  ? "Showing 0 of 0 media"
                  : `Showing ${browseOffset + 1}–${Math.min(
                      browseTotal,
                      browseOffset + browseItems.length,
                    )} of ${browseTotal} media`}
              </span>
              <button
                type="button"
                className="btn btn-outline"
                disabled={
                  browsePending ||
                  selectionPending ||
                  browseOffset + browseLimit >= browseTotal
                }
                onClick={() =>
                  void loadBrowse({
                    q: appliedFilters.q,
                    tag: appliedFilters.tag,
                    kinds: appliedFilters.kinds,
                    offset: browseOffset + browseLimit,
                  })
                }
              >
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
