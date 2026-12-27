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

import { BackgroundUploader } from "./background-uploader";

const ASSET = "a".repeat(64);
const TAG = "b".repeat(64);
const fetchMock = vi.fn();

interface FakeXhr {
  method: string;
  url: string;
  timeout: number;
  status: number;
  responseText: string;
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void };
  onload?: () => void;
  onerror?: () => void;
  ontimeout?: () => void;
  open: (method: string, url: string) => void;
  setRequestHeader: (name: string, value: string) => void;
  send: (body: unknown) => void;
}

const xhrState = vi.hoisted(() => ({ instances: [] as FakeXhr[] }));

class FakeXMLHttpRequest implements FakeXhr {
  method = "";
  url = "";
  timeout = 0;
  status = 0;
  responseText = "";
  upload: FakeXhr["upload"] = {};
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
  setRequestHeader(): void {}
  send(): void {}
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("BackgroundUploader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    refresh.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
    xhrState.instances.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards picker target, accept, initial browse, and initial tags to MediaPicker", () => {
    render(
      <BackgroundUploader
        target="home"
        accept="image/*,video/*"
        initialBrowse={{
          items: [
            {
              key: `library:${ASSET}`,
              assetId: ASSET,
              originalName: "public.png",
              kind: "image",
              visibility: "public",
              tags: [{ id: TAG, name: "Public Hero" }],
            },
          ],
          total: 1,
          limit: 12,
          offset: 0,
        }}
        initialTags={{
          items: [{ id: TAG, name: "Public Hero", referenceCount: 3 }],
          total: 1,
          limit: 20,
          offset: 0,
        }}
      />,
    );
    expect(screen.getByText("Home Page Background")).toBeInTheDocument();
    expect(screen.getByText("Public")).toBeInTheDocument();
    expect(screen.getByLabelText("Tag Public Hero for new Home Page Background upload")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Browse" }));
    expect(screen.getByText("public.png")).toBeInTheDocument();
    expect(screen.getAllByText("Public Hero").length).toBeGreaterThan(0);
  });

  it("rejects GIF, SVG, and audio inputs before uploading", async () => {
    render(<BackgroundUploader target="home" accept="image/*,video/*" />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["gif"], "anim.gif", { type: "image/gif" })] },
    });
    expect(await screen.findByText(/GIF is not supported/)).toBeInTheDocument();
    fireEvent.change(input, {
      target: { files: [new File(["svg"], "icon.svg", { type: "image/svg+xml" })] },
    });
    expect(await screen.findByText(/SVG is not supported/)).toBeInTheDocument();
    fireEvent.change(input, {
      target: { files: [new File(["audio"], "track.mp3", { type: "audio/mpeg" })] },
    });
    expect(await screen.findByText(/Only images and videos are allowed/)).toBeInTheDocument();
    expect(xhrState.instances).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("uploads for the admin private target and finalizes with selected tags", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ success: true, key: "admin_background" }));
    render(
      <BackgroundUploader
        target="admin"
        accept="image/*,video/*"
        initialTags={{
          items: [{ id: TAG, name: "Private Hero", referenceCount: 1 }],
          total: 1,
          limit: 20,
          offset: 0,
        }}
      />,
    );
    fireEvent.click(
      screen.getByLabelText("Tag Private Hero for new Admin Background upload"),
    );
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["image"], "admin.png", { type: "image/png" })] },
    });
    expect(xhrState.instances).toHaveLength(1);
    expect(xhrState.instances[0]!.url).toBe(
      "/api/admin/media/upload?target=admin&filename=admin.png",
    );
    await act(async () => {
      const xhr = xhrState.instances[0]!;
      xhr.status = 201;
      xhr.responseText = JSON.stringify({ assetId: ASSET });
      xhr.onload?.();
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/admin/media/finalize");
    expect(JSON.parse(init.body as string)).toEqual({
      assetId: ASSET,
      target: "admin",
      tagIds: [TAG],
    });
    expect(await screen.findByText("Upload complete.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
