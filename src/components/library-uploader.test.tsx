import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

const tusState = vi.hoisted(() => ({
  file: null as File | null,
  options: null as Record<string, unknown> | null,
  start: vi.fn(),
}));

vi.mock("tus-js-client", () => ({
  Upload: class {
    constructor(file: File, options: Record<string, unknown>) {
      tusState.file = file;
      tusState.options = options;
    }
    start(): void {
      tusState.start();
    }
  },
}));

import { LibraryUploader } from "./library-uploader";

const HASH = "a".repeat(64);
const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function capabilityResponse() {
  return jsonResponse({
    token: "upload-cap",
    maxBytes: 1024 * 1024,
    exp: 123,
    uploadUrl: "/media/uploads",
  });
}

function pickFile(file: File): void {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
}

describe("LibraryUploader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    tusState.file = null;
    tusState.options = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects GIF and SVG inputs before requesting a capability", async () => {
    render(<LibraryUploader />);
    pickFile(new File(["gif"], "anim.gif", { type: "image/gif" }));
    expect(await screen.findByText(/GIF is not supported/)).toBeInTheDocument();
    pickFile(new File(["svg"], "icon.svg", { type: "image/svg+xml" }));
    expect(await screen.findByText(/SVG is not supported/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests an audio claim for an audio file and finalizes on success", async () => {
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ success: true, key: `library:${HASH}` }));
    render(<LibraryUploader />);
    const file = new File(["audio"], "track.m4a", { type: "audio/mp4" });
    pickFile(file);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      maxBytes: file.size,
      visibility: "private",
      kind: "audio",
      ttl: 900,
    });
    expect(tusState.start).toHaveBeenCalledTimes(1);
    expect(tusState.file).toBe(file);
    expect(tusState.options?.metadata).toEqual({
      filename: "track.m4a",
      visibility: "private",
      kind: "audio",
    });

    const onSuccess = tusState.options?.onSuccess as (event: {
      lastResponse: { getHeader: (name: string) => string | undefined };
    }) => Promise<void>;
    await onSuccess({ lastResponse: { getHeader: (name) => (name === "x-media-asset-id" ? HASH : undefined) } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [finalizeUrl, finalizeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(finalizeUrl).toBe("/api/admin/media/finalize");
    expect(JSON.parse(finalizeInit.body as string)).toEqual({ assetId: HASH, target: "library" });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("lets the server probe video containers instead of claiming an ambiguous kind", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    pickFile(new File(["video"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("kind");
    expect(tusState.options?.metadata).toEqual({
      filename: "clip.mp4",
      visibility: "private",
    });
  });

  it("accepts .opus files and maps oversized upload errors", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.accept.split(",")).toContain(".opus");
    pickFile(new File(["audio"], "track.opus", { type: "" }));
    await waitFor(() => expect(tusState.options).not.toBeNull());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ kind: "audio" });

    const onError = tusState.options?.onError as (error: Error) => void;
    onError(new Error('Response code: 413 {"error":"payload_too_large"}'));
    expect(await screen.findByText(/larger than the current upload limit/)).toBeInTheDocument();
  });

  it("maps ingest and finalize error codes to actionable messages", async () => {
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "invalid_asset" }, 422));
    render(<LibraryUploader />);
    pickFile(new File(["audio"], "track.mp3", { type: "audio/mpeg" }));
    await waitFor(() => expect(tusState.options).not.toBeNull());

    const onError = tusState.options?.onError as (error: Error) => void;
    onError(new Error('Response code: 503 {"error":"video_transcode_queue_full"}'));
    expect(await screen.findByText(/queue is full/)).toBeInTheDocument();

    // Reset through capability flow to exercise a finalize rejection.
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "invalid_asset" }, 422));
    pickFile(new File(["video"], "clip.mp4", { type: "video/mp4" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const onSuccess = tusState.options?.onSuccess as (event: {
      lastResponse: { getHeader: (name: string) => string | undefined };
    }) => Promise<void>;
    await onSuccess({ lastResponse: { getHeader: () => HASH } });
    expect(
      await screen.findByText(/Only private images, videos, and audio files/),
    ).toBeInTheDocument();
  });
});
