import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMediaDelivery, type VideoDeliveryView } from "@/lib/media-delivery";
import { TEST_ASSET_ID, testVideoManifest } from "@/test/media-fixtures";

vi.mock("@/components/use-media-derivative-poll", () => ({
  useMediaDerivativePoll: vi.fn(),
}));

import { useMediaDerivativePoll } from "@/components/use-media-derivative-poll";
import { LiveMediaAsset } from "./live-media-asset";

const mockPoll = vi.mocked(useMediaDerivativePoll);
const SIZES = "(max-width: 960px) 100vw, 960px";

function viewFor(statuses: Parameters<typeof testVideoManifest>[0]): VideoDeliveryView {
  return buildMediaDelivery(testVideoManifest(statuses), {
    fileUrl: (file) => `/media/private/${TEST_ASSET_ID}/${file}?cap=cap-old`,
    sizes: SIZES,
    alt: "clip.mp4",
    loading: "eager",
  }) as VideoDeliveryView;
}

describe("LiveMediaAsset", () => {
  afterEach(() => {
    cleanup();
  });

  it("rebuilds ready sources and derivative details with the existing capability scope", () => {
    const initialManifest = testVideoManifest({ av1: "pending", h264: "ready" });
    const { container } = render(
      <LiveMediaAsset
        initialManifest={initialManifest}
        initialView={viewFor({ av1: "pending", h264: "ready" })}
        urlScope={{ visibility: "private", capability: "cap-old" }}
        sizes={SIZES}
      />,
    );
    expect(container.querySelectorAll("video source")).toHaveLength(1);
    expect(container.textContent).toContain("av1 (video/webm) · pending");
    const firstCall = mockPoll.mock.calls[0]?.[0];
    expect(firstCall?.assetIds).toEqual([TEST_ASSET_ID]);
    expect(firstCall?.pending).toBe(true);

    act(() => {
      firstCall?.onManifests([testVideoManifest({ av1: "ready", h264: "ready" })]);
    });
    expect(container.querySelectorAll("video source")).toHaveLength(2);
    expect(
      Array.from(container.querySelectorAll("video source")).map((source) =>
        source.getAttribute("src"),
      ),
    ).toEqual([
      `/media/private/${TEST_ASSET_ID}/av1.webm?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/h264.mp4?cap=cap-old`,
    ]);
    expect(container.textContent).toContain("av1 (video/webm) · ready");
    expect(container.textContent).not.toContain("cap-new");
    expect(mockPoll.mock.calls.at(-1)?.[0]?.pending).toBe(false);
  });
});
