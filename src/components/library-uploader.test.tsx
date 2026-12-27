import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

interface MockUpload {
  file: File;
  options: Record<string, unknown>;
  start: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
}

const tusState = vi.hoisted(() => ({
  uploads: [] as MockUpload[],
  throwOnStartFor: null as string | null,
}));

vi.mock("tus-js-client", () => ({
  Upload: class {
    file: File;
    options: Record<string, unknown>;
    start = vi.fn(() => {
      if (tusState.throwOnStartFor === this.file.name) {
        throw new Error("start failed");
      }
    });
    abort = vi.fn();
    constructor(file: File, options: Record<string, unknown>) {
      this.file = file;
      this.options = options;
      tusState.uploads.push(this);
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

function mockUploadFlow(): void {
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "/api/admin/media/upload-capability") return capabilityResponse();
    if (url === "/api/admin/media/finalize") {
      return jsonResponse({ success: true, key: `library:${HASH}` });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

function pickFiles(files: File[]): void {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
}

function imageFile(name: string): File {
  return new File(["image"], name, { type: "image/png" });
}

function uploadRow(name: string): HTMLElement {
  const row = screen
    .getAllByRole("listitem")
    .find((item) => item.textContent?.startsWith(`${name} ·`));
  if (!row) throw new Error(`missing upload row for ${name}`);
  return row;
}

type SuccessHandler = (event: {
  lastResponse: { getHeader: (name: string) => string | undefined };
}) => Promise<void> | void;

describe("LibraryUploader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    tusState.uploads.length = 0;
    tusState.throwOnStartFor = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts multiple files and rejects GIF and SVG inputs before requesting a capability", async () => {
    render(<LibraryUploader />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.multiple).toBe(true);
    pickFiles([new File(["gif"], "anim.gif", { type: "image/gif" })]);
    expect(await screen.findByText(/GIF is not supported/)).toBeInTheDocument();
    pickFiles([new File(["svg"], "icon.svg", { type: "image/svg+xml" })]);
    expect(await screen.findByText(/SVG is not supported/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests an audio claim for an audio file and finalizes on success", async () => {
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ success: true, key: `library:${HASH}` }));
    render(<LibraryUploader />);
    const file = new File(["audio"], "track.m4a", { type: "audio/mp4" });
    pickFiles([file]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      maxBytes: file.size,
      visibility: "private",
      kind: "audio",
      ttl: 900,
    });
    expect(tusState.uploads[0]!.start).toHaveBeenCalledTimes(1);
    expect(tusState.uploads[0]!.file).toBe(file);
    expect(tusState.uploads[0]!.options.metadata).toEqual({
      filename: "track.m4a",
      visibility: "private",
      kind: "audio",
    });

    const onSuccess = tusState.uploads[0]!.options.onSuccess as SuccessHandler;
    await act(async () => {
      await onSuccess({
        lastResponse: { getHeader: (name) => (name === "x-media-asset-id" ? HASH : undefined) },
      });
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [finalizeUrl, finalizeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(finalizeUrl).toBe("/api/admin/media/finalize");
    expect(JSON.parse(finalizeInit.body as string)).toEqual({
      assetId: HASH,
      target: "library",
      visibility: "private",
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
  });

  it("lets the server probe video containers instead of claiming an ambiguous kind", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    pickFiles([new File(["video"], "clip.mp4", { type: "video/mp4" })]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body).not.toHaveProperty("kind");
    expect(tusState.uploads[0]!.options.metadata).toEqual({
      filename: "clip.mp4",
      visibility: "private",
    });
  });

  it("threads public visibility through capability, tus metadata, finalize, and errors", async () => {
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "invalid_asset" }, 422));
    render(<LibraryUploader visibility="public" />);
    const file = new File(["image"], "public.png", { type: "image/png" });
    pickFiles([file]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    const [, capabilityInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(capabilityInit.body as string)).toEqual({
      maxBytes: file.size,
      visibility: "public",
      kind: "image",
      ttl: 900,
    });
    expect(tusState.uploads[0]!.options.metadata).toEqual({
      filename: "public.png",
      visibility: "public",
      kind: "image",
    });

    const onSuccess = tusState.uploads[0]!.options.onSuccess as SuccessHandler;
    await act(async () => {
      await onSuccess({
        lastResponse: { getHeader: (name) => (name === "x-media-asset-id" ? HASH : undefined) },
      });
    });
    const [, finalizeInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(finalizeInit.body as string)).toEqual({
      assetId: HASH,
      target: "library",
      visibility: "public",
    });
    expect(
      await screen.findByText(/Only public images, videos, and audio files/),
    ).toBeInTheDocument();
  });

  it("accepts .opus files and maps oversized upload errors", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.accept.split(",")).toContain(".opus");
    pickFiles([new File(["audio"], "track.opus", { type: "" })]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ kind: "audio" });

    const onError = tusState.uploads[0]!.options.onError as (error: Error) => void;
    onError(new Error('Response code: 413 {"error":"payload_too_large"}'));
    expect(
      await screen.findByText(/larger than the current upload limit/),
    ).toBeInTheDocument();
  });

  it("maps media-server backpressure and expiry codes to actionable messages", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    pickFiles([imageFile("busy.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    const onError = tusState.uploads[0]!.options.onError as (error: Error) => void;

    onError(new Error('Response code: 429 {"error":"too_many_active_uploads"}'));
    expect(
      await screen.findByText(/Too many uploads are already in progress/),
    ).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(capabilityResponse());
    pickFiles([imageFile("capacity.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(2));
    const onCapacityError = tusState.uploads[1]!.options.onError as (error: Error) => void;
    onCapacityError(new Error('Response code: 503 {"error":"upload_capacity_exhausted"}'));
    expect(await screen.findByText(/media upload service is busy/)).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(capabilityResponse());
    pickFiles([imageFile("expired.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(3));
    const onExpiredError = tusState.uploads[2]!.options.onError as (error: Error) => void;
    onExpiredError(new Error('Response code: 410 {"error":"upload_expired"}'));
    expect(await screen.findByText(/upload session expired/)).toBeInTheDocument();
  });

  it("maps ingest and finalize error codes to actionable messages", async () => {
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "invalid_asset" }, 422));
    render(<LibraryUploader />);
    pickFiles([new File(["audio"], "track.mp3", { type: "audio/mpeg" })]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));

    const onError = tusState.uploads[0]!.options.onError as (error: Error) => void;
    onError(new Error('Response code: 503 {"error":"video_transcode_queue_full"}'));
    expect(await screen.findByText(/queue is full/)).toBeInTheDocument();

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "invalid_asset" }, 422));
    pickFiles([new File(["video"], "clip.mp4", { type: "video/mp4" })]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(2));
    const onSuccess = tusState.uploads[1]!.options.onSuccess as SuccessHandler;
    await onSuccess({ lastResponse: { getHeader: () => HASH } });
    expect(
      await screen.findByText(/Only private images, videos, and audio files/),
    ).toBeInTheDocument();

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(capabilityResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "finalize_timeout" }, 504));
    pickFiles([imageFile("slow.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(3));
    const onTimeout = tusState.uploads[2]!.options.onSuccess as SuccessHandler;
    await onTimeout({ lastResponse: { getHeader: () => HASH } });
    expect(
      await screen.findByText(/timed out while publishing\. Refresh to check/),
    ).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows Preparing and Publishing states while the flow is in flight", async () => {
    let resolveCapability: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveCapability = resolve;
        }),
    );
    render(<LibraryUploader />);
    pickFiles([imageFile("pending.png")]);
    await waitFor(() => expect(uploadRow("pending.png")).toHaveTextContent("Preparing"));

    await act(async () => {
      resolveCapability?.(capabilityResponse());
    });
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));

    let resolveFinalize: ((response: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveFinalize = resolve;
        }),
    );
    const onSuccess = tusState.uploads[0]!.options.onSuccess as SuccessHandler;
    let successResult: Promise<void> | void;
    act(() => {
      successResult = onSuccess({ lastResponse: { getHeader: () => HASH } });
    });
    await waitFor(() =>
      expect(uploadRow("pending.png")).toHaveTextContent("Publishing…"),
    );
    await act(async () => {
      resolveFinalize?.(jsonResponse({ success: true, key: `library:${HASH}` }));
      await successResult;
    });
    await waitFor(() => expect(screen.queryByRole("listitem")).toBeNull());
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("starts three uploads by default and queues extra files until a slot frees", async () => {
    mockUploadFlow();
    render(<LibraryUploader />);
    pickFiles([
      imageFile("a.png"),
      imageFile("b.png"),
      imageFile("c.png"),
      imageFile("d.png"),
    ]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(3));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(tusState.uploads.map((upload) => upload.file.name)).toEqual([
      "a.png",
      "b.png",
      "c.png",
    ]);
    expect(uploadRow("d.png")).toHaveTextContent("Queued");

    const onErrorA = tusState.uploads[0]!.options.onError as (error: Error) => void;
    onErrorA(new Error("network down"));

    await waitFor(() => expect(tusState.uploads).toHaveLength(4));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(tusState.uploads[3]!.file.name).toBe("d.png");
    await waitFor(() => expect(uploadRow("d.png")).toHaveTextContent("Uploading… 0%"));
    expect(uploadRow("a.png")).toHaveTextContent(/could not be completed/);
    expect(uploadRow("b.png")).toHaveTextContent(/Uploading|Publishing/);
  });

  it("honors a custom max-parallel prop and starts queued files in FIFO order", async () => {
    mockUploadFlow();
    render(<LibraryUploader maxParallel={2} />);
    pickFiles([imageFile("first.png"), imageFile("second.png"), imageFile("third.png")]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(2));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tusState.uploads.map((upload) => upload.file.name)).toEqual([
      "first.png",
      "second.png",
    ]);
    expect(uploadRow("third.png")).toHaveTextContent("Queued");

    const onErrorFirst = tusState.uploads[0]!.options.onError as (error: Error) => void;
    onErrorFirst(new Error("failed"));
    await waitFor(() => expect(tusState.uploads).toHaveLength(3));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(tusState.uploads[2]!.file.name).toBe("third.png");
  });

  it("keeps independent per-file progress, finalize, and error state", async () => {
    mockUploadFlow();
    render(<LibraryUploader />);
    pickFiles([imageFile("one.png"), imageFile("two.png"), imageFile("three.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(3));

    const onProgressOne = tusState.uploads[0]!.options.onProgress as (
      sent: number,
      total: number,
    ) => void;
    onProgressOne(50, 100);
    await waitFor(() => expect(uploadRow("one.png")).toHaveTextContent("Uploading… 50%"));

    const onErrorTwo = tusState.uploads[1]!.options.onError as (error: Error) => void;
    onErrorTwo(new Error('Response code: 422 {"error":"invalid_image"}'));
    await waitFor(() =>
      expect(uploadRow("two.png")).toHaveTextContent(
        "The image could not be processed. Check that it is a valid image file.",
      ),
    );
    const onProgressTwo = tusState.uploads[1]!.options.onProgress as (
      sent: number,
      total: number,
    ) => void;
    onProgressTwo(80, 100);
    expect(uploadRow("two.png")).toHaveTextContent(
      "The image could not be processed. Check that it is a valid image file.",
    );

    const onSuccessThree = tusState.uploads[2]!.options.onSuccess as SuccessHandler;
    await onSuccessThree({ lastResponse: { getHeader: () => HASH } });
    await waitFor(() =>
      expect(screen.queryByText(/^three\.png/)).not.toBeInTheDocument(),
    );
    expect(uploadRow("one.png")).toHaveTextContent("Uploading… 50%");
    expect(uploadRow("two.png")).toHaveTextContent(/could not be processed/);
    expect(refresh).toHaveBeenCalledTimes(1);
    const finalizeCalls = fetchMock.mock.calls.filter(
      ([url]) => url === "/api/admin/media/finalize",
    );
    expect(finalizeCalls).toHaveLength(1);
  });

  it("maps an invalid upload request without blaming the file type", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "invalid_request_body" }, 400));
    render(<LibraryUploader />);
    pickFiles([imageFile("empty.png")]);

    expect(await screen.findByText(/upload request was rejected/i)).toBeInTheDocument();
    expect(screen.queryByText(/file type is not supported/i)).toBeNull();
  });

  it("maps a per-file rate limit error while another file proceeds", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "rate_limited" }, 429))
      .mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    pickFiles([imageFile("limited.png"), imageFile("allowed.png")]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    expect(tusState.uploads[0]!.file.name).toBe("allowed.png");
    expect(uploadRow("limited.png")).toHaveTextContent(
      "Too many uploads. Try again in a minute.",
    );
    expect(uploadRow("allowed.png")).toHaveTextContent("Uploading… 0%");
  });

  it("validates each selected file independently while valid files proceed", async () => {
    fetchMock.mockResolvedValueOnce(capabilityResponse());
    render(<LibraryUploader />);
    pickFiles([
      new File(["gif"], "bad.gif", { type: "image/gif" }),
      imageFile("good.png"),
    ]);

    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tusState.uploads[0]!.file.name).toBe("good.png");
    expect(uploadRow("bad.gif")).toHaveTextContent(/GIF is not supported/);
  });

  it("reports a synchronous start failure and releases the slot for the next queued file", async () => {
    mockUploadFlow();
    tusState.throwOnStartFor = "broken.png";
    render(<LibraryUploader maxParallel={1} />);
    pickFiles([imageFile("broken.png"), imageFile("next.png")]);

    await waitFor(() =>
      expect(uploadRow("broken.png")).toHaveTextContent(
        "The upload could not be completed. Try again.",
      ),
    );
    await waitFor(() => expect(tusState.uploads).toHaveLength(2));
    expect(tusState.uploads[1]!.file.name).toBe("next.png");
    await waitFor(() => expect(uploadRow("next.png")).toHaveTextContent("Uploading… 0%"));
  });

  it("keeps the input enabled, clears it after selection, and allows adding files mid-upload", async () => {
    mockUploadFlow();
    render(<LibraryUploader />);
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    pickFiles([imageFile("running.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    expect(input).toBeEnabled();
    expect(input.value).toBe("");

    pickFiles([imageFile("added.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(2));
    expect(tusState.uploads.map((upload) => upload.file.name)).toEqual([
      "running.png",
      "added.png",
    ]);
    expect(input).toBeEnabled();
    expect(input.value).toBe("");
  });

  it("ignores callbacks and aborts active uploads after unmount", async () => {
    mockUploadFlow();
    const { unmount } = render(<LibraryUploader />);
    pickFiles([imageFile("leaving.png")]);
    await waitFor(() => expect(tusState.uploads).toHaveLength(1));
    const upload = tusState.uploads[0]!;
    const onProgress = upload.options.onProgress as (sent: number, total: number) => void;
    const onSuccess = upload.options.onSuccess as SuccessHandler;
    const onError = upload.options.onError as (error: Error) => void;

    unmount();
    expect(upload.abort).toHaveBeenCalledWith(true);

    onProgress(50, 100);
    await onSuccess({ lastResponse: { getHeader: () => HASH } });
    onError(new Error("ignored"));
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
  });
});
