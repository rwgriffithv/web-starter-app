import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("@/app/admin/media/actions", () => ({
  browseMediaPickerAction: vi.fn(),
  listMediaPickerTagsAction: vi.fn(),
  reconcileMediaPickerUploadAction: vi.fn(),
  selectMediaPickerAction: vi.fn(),
}));

import {
  browseMediaPickerAction,
  listMediaPickerTagsAction,
  reconcileMediaPickerUploadAction,
  selectMediaPickerAction,
} from "@/app/admin/media/actions";
import type {
  MediaPickerBrowseResult,
  MediaPickerTagPage,
} from "@/lib/media-admin-types";
import { MediaPicker, type MediaPickerProps } from "./media-picker";

const ASSET = "a".repeat(64);
const TAG = "b".repeat(64);
const OTHER_TAG = "c".repeat(64);

const mockBrowse = vi.mocked(browseMediaPickerAction);
const mockTags = vi.mocked(listMediaPickerTagsAction);
const mockReconcile = vi.mocked(reconcileMediaPickerUploadAction);
const mockSelect = vi.mocked(selectMediaPickerAction);

const fetchMock = vi.fn();

interface FakeXhrInstance {
  method: string;
  url: string;
  headers: Record<string, string>;
  timeout: number;
  status: number;
  responseText: string;
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void };
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;
  send: (body: unknown) => void;
}

const xhrState = vi.hoisted(() => ({
  instances: [] as FakeXhrInstance[],
  respond: null as
    | ((xhr: FakeXhrInstance) => void)
    | null,
}));

class FakeXMLHttpRequest implements FakeXhrInstance {
  method = "";
  url = "";
  headers: Record<string, string> = {};
  timeout = 0;
  status = 0;
  responseText = "";
  upload: FakeXhrInstance["upload"] = {};
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;

  constructor() {
    xhrState.instances.push(this);
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(body: unknown): void {
    if (xhrState.respond) xhrState.respond(this);
    void body;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function tagPage(items: Array<{ id: string; name: string; referenceCount?: number }> = []): MediaPickerTagPage {
  return {
    items: items.map((tag) => ({
      id: tag.id,
      name: tag.name,
      referenceCount: tag.referenceCount ?? 1,
    })),
    total: items.length,
    limit: 20,
    offset: 0,
  };
}

function browsePage(overrides: Partial<MediaPickerBrowseResult> = {}): MediaPickerBrowseResult {
  return {
    items: [
      {
        key: `library:${ASSET}`,
        assetId: ASSET,
        originalName: "Hero Photo.png",
        kind: "image",
        visibility: "public",
        tags: [{ id: TAG, name: "Hero" }],
      },
    ],
    total: 1,
    limit: 12,
    offset: 0,
    ...overrides,
  };
}

function baseProps(overrides: Partial<MediaPickerProps> = {}): MediaPickerProps {
  return {
    target: "home",
    accept: "image/*,video/*",
    initialBrowse: browsePage(),
    initialTags: tagPage([
      { id: TAG, name: "Hero" },
      { id: OTHER_TAG, name: "Other" },
    ]),
    ...overrides,
  };
}

function pickFile(file: File): void {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

describe("MediaPicker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refresh.mockReset();
    mockBrowse.mockReset();
    mockTags.mockReset();
    mockReconcile.mockReset();
    mockSelect.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    xhrState.instances.length = 0;
    xhrState.respond = null;
    vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows human-readable target visibility and rejects unsupported uploads before XHR", async () => {
    render(<MediaPicker {...baseProps({ target: "admin", accept: "image/*,video/*" })} />);
    expect(screen.getByText(/Target:/)).toBeInTheDocument();
    expect(screen.getByText("Admin Background")).toBeInTheDocument();
    expect(screen.getByText("Private")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Upload" })).toHaveAttribute("aria-selected", "true");

    pickFile(new File(["gif"], "anim.gif", { type: "image/gif" }));
    expect(await screen.findByText(/GIF is not supported/)).toBeInTheDocument();
    pickFile(new File(["svg"], "icon.svg", { type: "image/svg+xml" }));
    expect(await screen.findByText(/SVG is not supported/)).toBeInTheDocument();
    pickFile(new File(["audio"], "track.mp3", { type: "audio/mpeg" }));
    expect(await screen.findByText(/Only images and videos are allowed/)).toBeInTheDocument();
    expect(xhrState.instances).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uploads, finalizes with selected library tags, clears upload tags, and refreshes", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, key: "home_background" }));
    render(<MediaPicker {...baseProps()} />);
    const hero = screen.getByLabelText("Tag Hero for new Home Page Background upload");
    fireEvent.click(hero);
    expect(hero).toBeChecked();

    const file = new File(["image"], "new.png", { type: "image/png" });
    pickFile(file);
    expect(xhrState.instances).toHaveLength(1);
    const xhr = xhrState.instances[0]!;
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe("/api/admin/media/upload?target=home&filename=new.png");
    expect(xhr.headers["content-type"]).toBe("image/png");
    expect(screen.getByText("Uploading… 0%")).toBeInTheDocument();

    await act(async () => {
      xhr.status = 201;
      xhr.responseText = JSON.stringify({ assetId: ASSET });
      xhr.onload?.();
    });

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/media/finalize");
    expect(JSON.parse(init.body as string)).toEqual({
      assetId: ASSET,
      target: "home",
      tagIds: [TAG],
    });
    expect(await screen.findByText("Upload complete.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Tag Hero for new Home Page Background upload")).not.toBeChecked();
  });

  it("maps upload HTTP error codes and reports ambiguous timeout reconciliation", async () => {
    xhrState.respond = (xhr) => {
      xhr.status = 401;
      xhr.responseText = JSON.stringify({ error: "unauthorized" });
      queueMicrotask(() => xhr.onload?.());
    };
    render(<MediaPicker {...baseProps()} />);
    pickFile(new File(["image"], "denied.png", { type: "image/png" }));
    expect(await screen.findByText(/Your session expired/)).toBeInTheDocument();
    expect(xhrState.instances).toHaveLength(1);

    xhrState.respond = null;
    vi.clearAllMocks();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "finalize_timeout" }, 504));
    mockReconcile.mockResolvedValueOnce({
      success: true,
      data: { assetId: ASSET, target: "home", key: "home_background", libraryKey: `library:${ASSET}` },
    });
    render(<MediaPicker {...baseProps()} />);
    pickFile(new File(["image"], "timed.png", { type: "image/png" }));
    const second = xhrState.instances[1]!;
    await act(async () => {
      second.status = 201;
      second.responseText = JSON.stringify({ assetId: ASSET });
      second.onload?.();
    });
    await waitFor(() => expect(mockReconcile).toHaveBeenCalledWith({
      assetId: ASSET,
      target: "home",
      tagIds: [],
    }));
    expect(await screen.findByText("Upload complete.")).toBeInTheDocument();
  });

  it("reports ambiguity when timeout reconciliation cannot confirm and refreshes", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network failure"));
    mockReconcile.mockResolvedValueOnce({ success: false, error: "not confirmed" });
    render(<MediaPicker {...baseProps()} />);
    pickFile(new File(["image"], "timeout.png", { type: "image/png" }));
    const xhr = xhrState.instances[0]!;
    await act(async () => {
      xhr.status = 201;
      xhr.responseText = JSON.stringify({ assetId: ASSET });
      xhr.onload?.();
    });
    expect(
      await screen.findByText(/The upload could not be confirmed\. Refresh/),
    ).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("searches, filters by tag and kinds, paginates, and selects a browse item", async () => {
    mockBrowse.mockResolvedValue({
      success: true,
      data: browsePage({
        items: [
          {
            key: `library:${ASSET}`,
            assetId: ASSET,
            originalName: "Filtered.png",
            kind: "image",
            visibility: "public",
            tags: [{ id: TAG, name: "Hero" }],
          },
        ],
        total: 25,
        limit: 12,
        offset: 0,
      }),
    });
    mockSelect.mockResolvedValueOnce({ success: true, data: { key: "home_background", assetId: ASSET } });
    render(<MediaPicker {...baseProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Browse" }));
    expect(screen.getByText("Hero Photo.png")).toBeInTheDocument();
    expect(screen.getByText("image · Public")).toBeInTheDocument();
    expect(screen.getAllByText("Hero").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Search public media filenames"), {
      target: { value: "hero query" },
    });
    fireEvent.click(screen.getByLabelText("Include video media"));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(mockBrowse).toHaveBeenLastCalledWith({
        target: "home",
        kinds: ["image"],
        offset: 0,
        limit: 12,
        q: "hero query",
      }),
    );

    mockBrowse.mockResolvedValueOnce({
      success: true,
      data: browsePage({ items: [], total: 0 }),
    });
    fireEvent.click(screen.getByRole("button", { name: /Hero/ }));
    await waitFor(() =>
      expect(mockBrowse).toHaveBeenLastCalledWith({
        target: "home",
        kinds: ["image"],
        offset: 0,
        limit: 12,
        q: "hero query",
        tag: TAG,
      }),
    );
    expect(await screen.findByText("No matches for the active filters.")).toBeInTheDocument();

    mockBrowse.mockResolvedValueOnce({
      success: true,
      data: browsePage({ total: 25, offset: 12 }),
    });
    // Reload first page total so Next is enabled.
    fireEvent.click(screen.getByRole("button", { name: "Clear tag filter" }));
    await waitFor(() => expect(mockBrowse).toHaveBeenCalledTimes(3));
    mockBrowse.mockResolvedValueOnce({
      success: true,
      data: browsePage({ total: 25, offset: 0 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(mockBrowse).toHaveBeenCalledTimes(4));
    // Initial browse has total 1, so selection works from the initial list if still shown.
    const select = screen.getByRole("button", { name: "Select Hero Photo.png" });
    fireEvent.click(select);
    await waitFor(() =>
      expect(mockSelect).toHaveBeenCalledWith({ assetId: ASSET, target: "home" }),
    );
    expect(await screen.findByText("Selected Hero Photo.png.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("paginates browse results with active filters and reports selection errors", async () => {
    const page = (offset: number, total = 25): MediaPickerBrowseResult =>
      browsePage({
        total,
        offset,
        items: [
          {
            key: `library:${ASSET}`,
            assetId: ASSET,
            originalName: `Page ${offset}.png`,
            kind: "image",
            visibility: "public",
            tags: [],
          },
        ],
      });
    mockBrowse.mockResolvedValueOnce({ success: true, data: page(0, 25) });
    mockSelect.mockResolvedValueOnce({ success: false, error: "That media asset does not match this target." });
    render(
      <MediaPicker
        {...baseProps({
          initialBrowse: page(0),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Browse" }));
    fireEvent.change(screen.getByLabelText("Search public media filenames"), {
      target: { value: "page" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(mockBrowse).toHaveBeenCalledTimes(1));
    await screen.findByText("Page 0.png");
    mockBrowse.mockResolvedValueOnce({
      success: true,
      data: page(12),
    });
    const next = screen.getByRole("button", { name: "Next" });
    expect(next).toBeEnabled();
    fireEvent.click(next);
    await waitFor(() =>
      expect(mockBrowse).toHaveBeenLastCalledWith({
        target: "home",
        kinds: ["image", "video"],
        offset: 12,
        limit: 12,
        q: "page",
      }),
    );
    // Select from the loaded page 12 item.
    fireEvent.click(screen.getByRole("button", { name: "Select Page 12.png" }));
    expect(
      await screen.findByText("That media asset does not match this target."),
    ).toBeInTheDocument();
  });

  it("shows local unavailable and retry states for browse and tag options", async () => {
    render(
      <MediaPicker
        {...baseProps({
          initialBrowse: null,
          initialBrowseUnavailable: true,
          initialTags: null,
          initialTagsUnavailable: true,
        })}
      />,
    );
    expect(screen.getByText(/Tag options are unavailable right now/)).toBeInTheDocument();
    mockTags.mockResolvedValueOnce({
      success: true,
      data: tagPage([{ id: TAG, name: "Hero" }]),
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry loading tags" }));
    expect(await screen.findByLabelText("Tag Hero for new Home Page Background upload")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Browse" }));
    // The browse tag selector also starts unavailable; retry its own control after loading browse.
    mockBrowse.mockResolvedValueOnce({ success: true, data: browsePage() });
    fireEvent.click(screen.getByRole("button", { name: "Retry loading media" }));
    await waitFor(() =>
      expect(mockBrowse).toHaveBeenCalledWith({
        target: "home",
        kinds: ["image", "video"],
        offset: 0,
        limit: 12,
      }),
    );
    expect(await screen.findByText("Hero Photo.png")).toBeInTheDocument();
  });

  it("prevents duplicate selection while pending", async () => {
    let resolveSelect: (value: { success: boolean; data?: { key: string; assetId: string } }) => void =
      () => {};
    mockSelect.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSelect = resolve;
      }),
    );
    render(<MediaPicker {...baseProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Browse" }));
    const button = screen.getByRole("button", { name: "Select Hero Photo.png" });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByLabelText("Search public media filenames")).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Hero\s+1 namespace-wide/ }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /Hero\s+1 namespace-wide/ }));
    expect(mockBrowse).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveSelect({ success: true, data: { key: "home_background", assetId: ASSET } });
    });
    expect(await screen.findByText("Selected Hero Photo.png.")).toBeInTheDocument();
  });
});
