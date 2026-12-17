import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_MEDIA_MANIFEST_BATCH_IDS,
  type MediaManifest,
} from "@/lib/media-manifest";
import { testImageManifest } from "@/test/media-fixtures";
import {
  DERIVATIVE_POLL_INTERVAL_MS,
  DERIVATIVE_POLL_MAX_MS,
  useMediaDerivativePoll,
  type DerivativePollOptions,
} from "./use-media-derivative-poll";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function Harness(props: DerivativePollOptions) {
  useMediaDerivativePoll(props);
  return null;
}

async function pollTick(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DERIVATIVE_POLL_INTERVAL_MS);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

const fetchMock = vi.fn();
const ASSET_ID = "a".repeat(64);

describe("useMediaDerivativePoll", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => jsonResponse({ items: [] }));
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("polls on a bounded interval while pending and stops when pending clears or it unmounts", async () => {
    const onManifests = vi.fn();
    const view = render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={onManifests}
      />,
    );
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pollTick();
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    view.rerender(
      <Harness
        pending={false}
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={onManifests}
      />,
    );
    await pollTick();
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    view.rerender(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={onManifests}
      />,
    );
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    view.unmount();
    await pollTick();
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("uses refreshed callbacks and asset ids without restarting the poll window", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={first}
      />,
    );
    await pollTick();
    expect(first).toHaveBeenCalledWith([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(
      new Date(
        Date.parse("2026-12-17T00:00:00Z") +
          DERIVATIVE_POLL_MAX_MS -
          DERIVATIVE_POLL_INTERVAL_MS * 2,
      ),
    );
    const other = "b".repeat(64);
    rerender(
      <Harness
        pending
        assetIds={[other]}
        source="admin"
        onManifests={second}
      />,
    );
    await pollTick();
    expect(second).toHaveBeenCalledWith([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)),
    ).toEqual({ assetIds: [other] });

    await pollTick();
    await pollTick();
    expect(second).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("delivers validated manifests and ignores failed or malformed responses", async () => {
    const onManifests = vi.fn();
    const manifest = {
      assetId: ASSET_ID,
      blobId: "b".repeat(64),
      originalName: "clip.mp4",
      kind: "video",
      mime: "video/mp4",
      ext: "mp4",
      size: 100,
      width: 100,
      height: 50,
      durationMs: 1000,
      poster: {
        formats: [
          {
            format: "avif",
            mime: "image/avif",
            files: [{ file: "poster.avif", width: 100, height: 50, size: 4 }],
          },
          {
            format: "webp",
            mime: "image/webp",
            files: [{ file: "poster.webp", width: 100, height: 50, size: 5 }],
          },
          {
            format: "jpg",
            mime: "image/jpeg",
            files: [{ file: "poster.jpg", width: 100, height: 50, size: 6 }],
          },
        ],
      },
      video: [
        {
          variant: "av1",
          file: "av1.webm",
          format: "webm",
          mime: "video/webm",
          videoCodec: "av1",
          audioCodec: "opus",
          width: 100,
          height: 50,
          durationMs: 1000,
          size: 20,
          status: "ready",
        },
        {
          variant: "h264",
          file: "h264.mp4",
          format: "mp4",
          mime: "video/mp4",
          videoCodec: "h264",
          audioCodec: "aac",
          width: 100,
          height: 50,
          durationMs: 1000,
          size: 20,
          status: "ready",
        },
      ],
    } satisfies MediaManifest;
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ items: [manifest] }))
      .mockResolvedValueOnce(jsonResponse({ items: [{ nope: true }] }))
      .mockResolvedValueOnce(new Response("down", { status: 502 }))
      .mockResolvedValueOnce(jsonResponse({ items: [manifest] }));
    render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={onManifests}
      />,
    );
    await pollTick();
    expect(onManifests).toHaveBeenCalledTimes(1);
    expect(onManifests.mock.calls[0]?.[0]).toEqual([manifest]);
    await pollTick();
    await pollTick();
    expect(onManifests).toHaveBeenCalledTimes(1);
    await pollTick();
    expect(onManifests).toHaveBeenCalledTimes(2);
  });

  it("chunks admin status polls at the manifest batch limit and combines results", async () => {
    const onManifests = vi.fn();
    const ids = Array.from({ length: MAX_MEDIA_MANIFEST_BATCH_IDS + 2 }, (_, index) =>
      index.toString(16).padStart(64, "0"),
    );
    const first = testImageManifest({ assetId: ids[0]!, blobId: ids[0]! });
    const second = testImageManifest({
      assetId: ids[MAX_MEDIA_MANIFEST_BATCH_IDS]!,
      blobId: ids[MAX_MEDIA_MANIFEST_BATCH_IDS]!,
    });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ items: [first] }))
      .mockResolvedValueOnce(jsonResponse({ items: [second] }));
    render(
      <Harness
        pending
        assetIds={ids}
        source="admin"
        onManifests={onManifests}
      />,
    );

    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/admin/media/derivative-status",
      "/api/admin/media/derivative-status",
    ]);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(firstBody.assetIds).toHaveLength(MAX_MEDIA_MANIFEST_BATCH_IDS);
    expect(secondBody.assetIds).toEqual([
      ids[MAX_MEDIA_MANIFEST_BATCH_IDS],
      ids[MAX_MEDIA_MANIFEST_BATCH_IDS + 1],
    ]);
    expect(onManifests).toHaveBeenCalledTimes(1);
    expect(onManifests).toHaveBeenCalledWith([first, second]);
  });

  it("pauses while user-initiated media playback is active", async () => {
    const video = document.createElement("video");
    let paused = false;
    Object.defineProperty(video, "paused", { get: () => paused, configurable: true });
    Object.defineProperty(video, "ended", { get: () => false, configurable: true });
    document.body.appendChild(video);

    render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={vi.fn()}
      />,
    );
    await pollTick();
    await pollTick();
    expect(fetchMock).not.toHaveBeenCalled();

    paused = true;
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps polling while a decorative auto-playing background video plays", async () => {
    const background = document.createElement("video");
    background.autoplay = true;
    background.muted = true;
    Object.defineProperty(background, "paused", { get: () => false, configurable: true });
    Object.defineProperty(background, "ended", { get: () => false, configurable: true });
    document.body.appendChild(background);

    render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={vi.fn()}
      />,
    );
    await pollTick();
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops after the maximum video job window plus grace", async () => {
    render(
      <Harness
        pending
        assetIds={[ASSET_ID]}
        source="admin"
        onManifests={vi.fn()}
      />,
    );
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + DERIVATIVE_POLL_MAX_MS);
    await pollTick();
    await pollTick();
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
