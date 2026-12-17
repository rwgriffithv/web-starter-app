import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMediaDelivery, type MediaDeliveryView } from "@/lib/media-delivery";
import {
  TEST_ASSET_ID,
  testAudioManifest,
  testImageManifest,
  testVideoManifest,
} from "@/test/media-fixtures";
import { MediaLibraryGrid, type MediaLibraryCardView } from "./media-library-grid";
import { DERIVATIVE_POLL_INTERVAL_MS } from "./use-media-derivative-poll";

const VIDEO_ID = "c".repeat(64);
const AUDIO_ID = "d".repeat(64);
const CARD_SIZES = "(max-width: 640px) 100vw, 14rem";

function cardsFor(cap: string): MediaLibraryCardView[] {
  const fileUrl = (mediaId: string) => (file: string) =>
    `/media/private/${mediaId}/${file}?cap=${cap}`;
  return [
    {
      key: `library:${TEST_ASSET_ID}`,
      mediaId: TEST_ASSET_ID,
      originalName: "photo.png",
      kindLabel: "image · image/png",
      badge: null,
      view: buildMediaDelivery(testImageManifest(), {
        fileUrl: fileUrl(TEST_ASSET_ID),
        sizes: CARD_SIZES,
      }) as MediaDeliveryView,
    },
    {
      key: `library:${VIDEO_ID}`,
      mediaId: VIDEO_ID,
      originalName: "clip.mp4",
      kindLabel: "video · video/mp4",
      badge: "Optimizing",
      view: buildMediaDelivery(
        testVideoManifest({ av1: "pending", h264: "ready" }, { assetId: VIDEO_ID }),
        { fileUrl: fileUrl(VIDEO_ID), sizes: CARD_SIZES },
      ) as MediaDeliveryView,
    },
    {
      key: `library:${AUDIO_ID}`,
      mediaId: AUDIO_ID,
      originalName: "track.mp3",
      kindLabel: "audio · audio/mpeg",
      badge: "Optimizing",
      view: buildMediaDelivery(
        testAudioManifest({ opus: "ready", aac: "pending" }, { assetId: AUDIO_ID }),
        { fileUrl: fileUrl(AUDIO_ID), sizes: CARD_SIZES },
      ) as MediaDeliveryView,
    },
  ];
}

function mediaAttributeValues(container: HTMLElement): string[] {
  const values: string[] = [];
  for (const element of container.querySelectorAll("img, source, video")) {
    for (const attribute of ["src", "srcset", "poster"]) {
      const value = element.getAttribute(attribute);
      if (value) values.push(value);
    }
  }
  return values;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function pollTick(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DERIVATIVE_POLL_INTERVAL_MS);
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

const fetchMock = vi.fn();

describe("MediaLibraryGrid", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders one shared capability, hides duplicate status text, and polls pending asset ids", async () => {
    const cards = cardsFor("cap-old");
    fetchMock.mockResolvedValue(jsonResponse({ items: [] }));
    const { container } = render(
      <MediaLibraryGrid
        cards={cards}
        sizes={CARD_SIZES}
        urlScope={{ visibility: "private", capability: "cap-old" }}
      />,
    );
    expect(container.querySelectorAll(".media-library-card")).toHaveLength(3);
    expect(container.querySelectorAll(".media-status")).toHaveLength(0);
    expect(container.querySelectorAll(".badge")).toHaveLength(2);
    expect(mediaAttributeValues(container).every((value) => value.includes("cap=cap-old"))).toBe(
      true,
    );

    await pollTick();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/media/derivative-status",
      expect.objectContaining({
        method: "POST",
        cache: "no-store",
        body: JSON.stringify({ assetIds: [VIDEO_ID, AUDIO_ID] }),
      }),
    );
  });

  it("updates ready sources from status polling without re-minting capability URLs", async () => {
    const cards = cardsFor("cap-old");
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        items: [
          testVideoManifest({ av1: "ready", h264: "ready" }, { assetId: VIDEO_ID }),
          testAudioManifest({ opus: "ready", aac: "ready" }, { assetId: AUDIO_ID }),
        ],
      }),
    );
    const { container } = render(
      <MediaLibraryGrid
        cards={cards}
        sizes={CARD_SIZES}
        urlScope={{ visibility: "private", capability: "cap-old" }}
      />,
    );

    expect(container.querySelectorAll("video source")).toHaveLength(1);
    expect(container.querySelectorAll("audio source")).toHaveLength(1);

    await pollTick();
    expect(container.querySelectorAll(".badge")).toHaveLength(0);
    const videoSources = Array.from(container.querySelectorAll("video source")).map((source) =>
      source.getAttribute("src"),
    );
    expect(videoSources).toEqual([
      `/media/private/${VIDEO_ID}/av1.webm?cap=cap-old`,
      `/media/private/${VIDEO_ID}/h264.mp4?cap=cap-old`,
    ]);
    const audioSources = Array.from(container.querySelectorAll("audio source")).map((source) =>
      source.getAttribute("src"),
    );
    expect(audioSources).toEqual([
      `/media/private/${AUDIO_ID}/opus.opus?cap=cap-old`,
      `/media/private/${AUDIO_ID}/aac.m4a?cap=cap-old`,
    ]);
    const values = mediaAttributeValues(container);
    expect(values.some((value) => value.includes("cap-new"))).toBe(false);
    expect(values.every((value) => value.includes("cap=cap-old"))).toBe(true);
  });

  it("keeps the video element and unchanged sources stable across status-only updates", async () => {
    const cards = cardsFor("cap-old");
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        items: [
          testVideoManifest(
            { av1: "running", h264: "ready" },
            { assetId: VIDEO_ID },
          ),
        ],
      }),
    );
    const { container } = render(
      <MediaLibraryGrid
        cards={cards}
        sizes={CARD_SIZES}
        urlScope={{ visibility: "private", capability: "cap-old" }}
      />,
    );
    const firstVideo = container.querySelector("video");

    await pollTick();
    expect(container.querySelector("video")).toBe(firstVideo);
    expect(container.querySelectorAll("video source").length).toBe(1);
    expect(
      mediaAttributeValues(container)
        .filter((value) => value.includes(`/media/private/${VIDEO_ID}/`))
        .every((value) => value.includes("cap=cap-old")),
    ).toBe(true);
  });

  it("stops polling once pending assets settle", async () => {
    const cards = cardsFor("cap-old");
    fetchMock.mockResolvedValue(
      jsonResponse({
        items: [
          testVideoManifest({ av1: "ready", h264: "ready" }, { assetId: VIDEO_ID }),
          testAudioManifest({ opus: "ready", aac: "ready" }, { assetId: AUDIO_ID }),
        ],
      }),
    );
    render(
      <MediaLibraryGrid
        cards={cards}
        sizes={CARD_SIZES}
        urlScope={{ visibility: "private", capability: "cap-old" }}
      />,
    );

    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await pollTick();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
