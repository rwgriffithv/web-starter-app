import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  setBackground: vi.fn(),
}));
vi.mock("@/lib/media-client", () => {
  class MediaServiceError extends Error {
    readonly status: number;
    readonly body: string;
    readonly timedOut: boolean;
    constructor(status: number, body: string, options: { timedOut?: boolean } = {}) {
      super(`Media service request failed (${status}): ${body}`);
      this.name = "MediaServiceError";
      this.status = status;
      this.body = body;
      this.timedOut = options.timedOut ?? false;
    }
  }
  return {
    getMediaSettings: vi.fn(),
    MediaServiceError,
    updateMediaSettings: vi.fn(),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { getMediaSettings, MediaServiceError, updateMediaSettings } from "@/lib/media-client";
import { clearBackground, saveMediaSettings } from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockSetBackground = vi.mocked(setBackground);
const mockGetMediaSettings = vi.mocked(getMediaSettings);
const mockUpdateMediaSettings = vi.mocked(updateMediaSettings);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("media admin actions", () => {
  it("rejects unauthorized callers for every action", async () => {
    mockIsAdmin.mockResolvedValue(false);
    const unauthorized = { success: false, error: "Unauthorized." };
    expect(await clearBackground(null, formData({ target: "home" }))).toEqual(unauthorized);
    expect(await saveMediaSettings(null, formData({ setting_rate_limit_public: "1" }))).toEqual(
      unauthorized,
    );
    expect(mockSetBackground).not.toHaveBeenCalled();
    expect(mockUpdateMediaSettings).not.toHaveBeenCalled();
  });

  it("clears the requested background", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(await clearBackground(null, formData({ target: "admin" }))).toEqual({ success: true });
    expect(mockSetBackground).toHaveBeenCalledWith(ADMIN_BACKGROUND_KEY, null);
  });

  it("rejects an invalid background target", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(await clearBackground(null, formData({ target: "other" }))).toEqual({
      success: false,
      error: "Invalid background target.",
    });
    expect(mockSetBackground).not.toHaveBeenCalled();
  });

  it("rejects the whole media batch when any field is invalid", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(
      await saveMediaSettings(
        null,
        formData({ setting_rate_limit_public: "500", setting_max_upload_mb: "not-a-number" }),
      ),
    ).toEqual({ success: false, error: "Invalid value for: max_upload_mb." });
    expect(mockUpdateMediaSettings).not.toHaveBeenCalled();
  });

  it("forwards numeric media settings and surfaces service errors", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockUpdateMediaSettings.mockResolvedValue({ settings: {} });
    expect(
      await saveMediaSettings(
        null,
        formData({ setting_rate_limit_public: "500", ignored: "x" }),
      ),
    ).toEqual({ success: true });
    expect(mockUpdateMediaSettings).toHaveBeenCalledWith({ rate_limit_public: 500 });

    mockUpdateMediaSettings.mockRejectedValue(new Error("media down"));
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({ success: false, error: "Failed to update media settings." });
  });

  it("treats a timed-out settings write as success when the read matches", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockUpdateMediaSettings.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetMediaSettings.mockResolvedValue({
      settings: { rate_limit_public: 500 },
      definitions: [],
      variants: [],
    });
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({ success: true });
  });

  it("reports an ambiguous timeout when the settings read does not match", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockUpdateMediaSettings.mockRejectedValue(
      new MediaServiceError(0, "media service timeout", { timedOut: true }),
    );
    mockGetMediaSettings.mockResolvedValue({
      settings: { rate_limit_public: 100 },
      definitions: [],
      variants: [],
    });
    expect(
      await saveMediaSettings(null, formData({ setting_rate_limit_public: "500" })),
    ).toEqual({
      success: false,
      error: "The media service timed out. The change may have been applied; refresh to check.",
    });
  });
});
