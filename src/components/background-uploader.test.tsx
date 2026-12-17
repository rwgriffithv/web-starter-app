import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

import { BackgroundUploader } from "./background-uploader";

describe("BackgroundUploader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(refresh).not.toHaveBeenCalled();
  });
});
