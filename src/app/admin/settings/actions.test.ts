import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/site-config", () => ({ setSiteConfig: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { setSiteConfig } from "@/lib/site-config";
import { updateSiteName } from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockSetSiteConfig = vi.mocked(setSiteConfig);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("general settings actions", () => {
  it("rejects unauthorized callers", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(await updateSiteName(null, formData({ siteName: "x" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockSetSiteConfig).not.toHaveBeenCalled();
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
    expect(await updateSiteName(null, formData({ siteName: "x".repeat(129) }))).toEqual({
      success: false,
      error: "Site name must be 128 characters or fewer.",
    });
    expect(mockSetSiteConfig).toHaveBeenCalledTimes(1);
  });

  it("maps database errors to a generic message", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockSetSiteConfig.mockImplementation(() => {
      throw new Error("db down");
    });
    expect(await updateSiteName(null, formData({ siteName: "x" }))).toEqual({
      success: false,
      error: "Failed to save the site name.",
    });
  });
});
