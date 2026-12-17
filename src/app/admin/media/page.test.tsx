import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ getSessionToken: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  getBackground: vi.fn(),
  getBackgroundManifest: vi.fn(),
  publicBackgroundView: vi.fn(),
}));
vi.mock("@/lib/private-backgrounds", () => ({
  privateBackgroundView: vi.fn(),
}));
vi.mock("@/lib/media-client", () => ({
  getMediaSettings: vi.fn(),
}));
vi.mock("@/components/background-uploader", () => ({
  BackgroundUploader: ({ target, accept }: { target: string; accept: string }) => (
    <div data-testid={`uploader-${target}`} data-accept={accept} />
  ),
}));
vi.mock("@/components/media-background", () => ({
  MediaBackground: ({ view, variant }: { view: { kind: string }; variant?: string }) => (
    <div data-testid="background-preview" data-kind={view.kind} data-variant={variant} />
  ),
}));
vi.mock("./media-forms", () => ({
  ClearBackgroundForm: ({ target }: { target: string }) => (
    <div data-testid={`clear-${target}`} />
  ),
  MediaSettingsForm: ({
    mediaSettings,
  }: {
    mediaSettings: { definitions: Array<{ key: string; unit?: string; label: string }> };
  }) => (
    <div data-testid="settings-form">
      {mediaSettings.definitions.map((definition) => (
        <span key={definition.key}>{definition.label}{definition.unit ? ` (${definition.unit})` : ""}</span>
      ))}
    </div>
  ),
}));

import { getBackground, getBackgroundManifest, publicBackgroundView } from "@/lib/backgrounds";
import { getSessionToken } from "@/lib/auth";
import { getMediaSettings } from "@/lib/media-client";
import { privateBackgroundView } from "@/lib/private-backgrounds";
import AdminMediaPage from "./page";

const mockToken = vi.mocked(getSessionToken);
const mockBackground = vi.mocked(getBackground);
const mockManifest = vi.mocked(getBackgroundManifest);
const mockPublicView = vi.mocked(publicBackgroundView);
const mockPrivateView = vi.mocked(privateBackgroundView);
const mockSettings = vi.mocked(getMediaSettings);

describe("AdminMediaPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockToken.mockResolvedValue("session");
    mockBackground.mockResolvedValue({ mediaId: "a".repeat(64) });
    mockManifest.mockResolvedValue(null);
    mockPublicView.mockReturnValue({ kind: "image" } as never);
    mockPrivateView.mockResolvedValue({
      mediaId: "b".repeat(64),
      view: { kind: "video" },
      urlScope: { visibility: "private", capability: "cap-token" },
    } as never);
    mockSettings.mockResolvedValue({
      settings: { video_transcode_concurrency: 1 },
      definitions: [
        {
          key: "video_transcode_concurrency",
          label: "Video transcode workers",
          default: 1,
          min: 1,
          max: 8,
          unit: "workers",
        },
      ],
      variants: [],
    });
  });

  it("renders previews from manifest-driven views and the live settings definitions", async () => {
    const { getAllByTestId, getByTestId, getByText } = render(await AdminMediaPage());
    const previews = getAllByTestId("background-preview");
    expect(previews.map((preview) => preview.getAttribute("data-kind"))).toEqual([
      "image",
      "video",
    ]);
    expect(previews.every((preview) => preview.getAttribute("data-variant") === "preview")).toBe(true);
    expect(getByTestId("uploader-home").getAttribute("data-accept")).toContain("video/quicktime");
    expect(getByTestId("settings-form")).toBeInTheDocument();
    expect(getByText(/Video transcode workers \(workers\)/)).toBeInTheDocument();
    expect(getByTestId("clear-home")).toBeInTheDocument();
    expect(getByTestId("clear-admin")).toBeInTheDocument();
  });

  it("fails closed when private media or settings are unavailable", async () => {
    mockPrivateView.mockResolvedValue(null);
    mockPublicView.mockReturnValue(null);
    mockSettings.mockRejectedValue(new Error("media down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { queryAllByTestId, getByText } = render(await AdminMediaPage());
    expect(queryAllByTestId("background-preview")).toHaveLength(0);
    expect(getByText(/Media service unavailable/)).toBeInTheDocument();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
