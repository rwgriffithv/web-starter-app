import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buildMediaDelivery, type AudioDeliveryView } from "@/lib/media-delivery";
import { TEST_ASSET_ID, testAudioManifest } from "@/test/media-fixtures";
import { MediaAudio } from "./media-audio";

function viewFor(
  statuses: Parameters<typeof testAudioManifest>[0] = {},
  cap = "cap-old",
): AudioDeliveryView {
  return buildMediaDelivery(testAudioManifest(statuses), {
    fileUrl: (file) => `/media/private/${TEST_ASSET_ID}/${file}?cap=${cap}`,
  }) as AudioDeliveryView;
}

describe("MediaAudio", () => {
  it("renders controls with Opus then AAC container-MIME sources", () => {
    const { container } = render(<MediaAudio view={viewFor()} label="Track" />);
    const audio = container.querySelector("audio");
    expect(audio).not.toBeNull();
    expect(audio?.hasAttribute("controls")).toBe(true);
    expect(audio?.getAttribute("preload")).toBe("metadata");
    expect(audio?.getAttribute("aria-label")).toBe("Track");
    const sources = Array.from(audio?.querySelectorAll("source") ?? []);
    expect(sources.map((source) => source.getAttribute("type"))).toEqual([
      "audio/ogg",
      "audio/mp4",
    ]);
    expect(sources.map((source) => source.getAttribute("src"))).toEqual([
      `/media/private/${TEST_ASSET_ID}/opus.opus?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/aac.m4a?cap=cap-old`,
    ]);
    expect(container.querySelector(".media-status")).toBeNull();
  });

  it("renders status outside the element for pending and failed states", () => {
    const pending = render(
      <MediaAudio view={viewFor({ opus: "running", aac: "pending" })} />,
    );
    expect(pending.container.querySelector("audio")).toBeNull();
    const status = pending.container.querySelector(".media-status");
    expect(status?.textContent).toBe("Processing audio…");
    expect(status?.closest("audio")).toBeNull();

    const failed = render(<MediaAudio view={viewFor({ opus: "failed", aac: "failed" })} />);
    expect(failed.container.querySelector("audio")).toBeNull();
    expect(failed.container.querySelector(".media-status")?.textContent).toBe(
      "Audio processing failed.",
    );

    const partial = render(<MediaAudio view={viewFor({ opus: "ready", aac: "running" })} />);
    expect(partial.container.querySelectorAll("audio source")).toHaveLength(1);
    expect(partial.container.querySelector(".media-status")?.textContent).toBe(
      "Optimizing additional audio formats…",
    );
  });

  it("shows playback failure status outside the controls and clears it when sources change", () => {
    const { container, rerender } = render(<MediaAudio view={viewFor()} />);
    const audio = container.querySelector("audio")!;
    fireEvent.error(audio);
    const status = container.querySelector(".media-status");
    expect(status?.textContent).toBe("Audio playback failed.");
    expect(status?.closest("audio")).toBeNull();

    rerender(<MediaAudio view={viewFor({ opus: "ready", aac: "failed" })} />);
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector(".media-status")).toBeNull();
    expect(container.querySelectorAll("audio source")).toHaveLength(1);
  });

  it("can suppress derivative status text while retaining playback errors", () => {
    const pending = render(
      <MediaAudio view={viewFor({ opus: "running", aac: "pending" })} showStatus={false} />,
    );
    expect(pending.container.querySelector("audio")).toBeNull();
    expect(pending.container.querySelector(".media-status")).toBeNull();

    const ready = render(<MediaAudio view={viewFor()} showStatus={false} />);
    fireEvent.error(ready.container.querySelector("audio")!);
    expect(ready.container.querySelector(".media-status")?.textContent).toBe(
      "Audio playback failed.",
    );
  });

  it("keeps the audio element stable across status-only updates and remounts on source-set changes", () => {
    const { container, rerender } = render(
      <MediaAudio view={viewFor({ opus: "ready", aac: "pending" })} />,
    );
    const firstAudio = container.querySelector("audio");
    rerender(<MediaAudio view={viewFor({ opus: "ready", aac: "running" })} />);
    expect(container.querySelector("audio")).toBe(firstAudio);
    expect(container.querySelectorAll("audio source")).toHaveLength(1);
    expect(container.querySelector("audio source")?.getAttribute("src")).toBe(
      `/media/private/${TEST_ASSET_ID}/opus.opus?cap=cap-old`,
    );

    rerender(<MediaAudio view={viewFor({ opus: "ready", aac: "ready" })} />);
    expect(container.querySelector("audio")).not.toBe(firstAudio);
    expect(container.querySelectorAll("audio source")).toHaveLength(2);
    expect(
      Array.from(container.querySelectorAll("audio source")).map((source) =>
        source.getAttribute("src"),
      ),
    ).toEqual([
      `/media/private/${TEST_ASSET_ID}/opus.opus?cap=cap-old`,
      `/media/private/${TEST_ASSET_ID}/aac.m4a?cap=cap-old`,
    ]);
  });
});
