import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/site-config", () => ({ setSiteConfig: vi.fn() }));
vi.mock("@/lib/backgrounds", () => ({
  ADMIN_BACKGROUND_KEY: "admin_background",
  HOME_BACKGROUND_KEY: "home_background",
  setBackground: vi.fn(),
}));
vi.mock("@/lib/media-client", () => ({ updateMediaSettings: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { ADMIN_BACKGROUND_KEY, setBackground } from "@/lib/backgrounds";
import { updateMediaSettings } from "@/lib/media-client";
import { setSiteConfig } from "@/lib/site-config";
import { clearBackground, saveMediaSettings, updateSiteName } from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockSetSiteConfig = vi.mocked(setSiteConfig);
const mockSetBackground = vi.mocked(setBackground);
const mockUpdateMediaSettings = vi.mocked(updateMediaSettings);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("admin settings actions", () => {
  it("rejects unauthorized callers for every action", async () => {
    mockIsAdmin.mockResolvedValue(false);
    const unauthorized = { success: false, error: "Unauthorized." };
    expect(await updateSiteName(null, formData({ siteName: "x" }))).toEqual(unauthorized);
    expect(await clearBackground(null, formData({ target: "home" }))).toEqual(unauthorized);
    expect(await saveMediaSettings(null, formData({ setting_rate_limit_public: "1" }))).toEqual(
      unauthorized,
    );
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
    expect(mockSetBackground).not.toHaveBeenCalled();
    expect(mockUpdateMediaSettings).not.toHaveBeenCalled();
  });

  it("updates the site name and rejects an empty value", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(await updateSiteName(null, formData({ siteName: "  New Name  " }))).toEqual({
      success: true,
    });
    expect(mockSetSiteConfig).toHaveBeenCalledWith("site_name", "New Name");

    expect(await updateSiteName(null, formData({ siteName: "   " }))).toEqual({
      success: false,
      error: "Site name is required.",
    });
  });

  it("surfaces database errors", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockSetSiteConfig.mockImplementation(() => {
      throw new Error("db down");
    });
    expect(await updateSiteName(null, formData({ siteName: "x" }))).toEqual({
      success: false,
      error: "db down",
    });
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
    ).toEqual({ success: false, error: "media down" });
  });
});
