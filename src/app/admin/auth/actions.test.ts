import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ updateAuthSettings: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { isAdmin } from "@/lib/auth";
import { updateAuthSettings } from "@/lib/auth-client";
import { saveAuthSettings } from "./actions";

const mockIsAdmin = vi.mocked(isAdmin);
const mockUpdateAuthSettings = vi.mocked(updateAuthSettings);

function formData(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("saveAuthSettings", () => {
  it("rejects non-admin callers without touching the auth service", async () => {
    mockIsAdmin.mockResolvedValue(false);
    expect(
      await saveAuthSettings(null, formData({ setting_access_ttl_seconds: "60" })),
    ).toEqual({ success: false, error: "Unauthorized." });
    expect(mockUpdateAuthSettings).not.toHaveBeenCalled();
  });

  it("forwards numeric setting_* fields and revalidates", async () => {
    mockIsAdmin.mockResolvedValue(true);
    mockUpdateAuthSettings.mockResolvedValue({ settings: {} });
    expect(
      await saveAuthSettings(
        null,
        formData({ setting_access_ttl_seconds: "3600", setting_password_min_length: "12", ignored: "x" }),
      ),
    ).toEqual({ success: true });
    expect(mockUpdateAuthSettings).toHaveBeenCalledWith({
      access_ttl_seconds: 3600,
      password_min_length: 12,
    });
  });

  it("rejects the whole batch when any field is invalid", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(
      await saveAuthSettings(
        null,
        formData({ setting_access_ttl_seconds: "3600", setting_password_min_length: "" }),
      ),
    ).toEqual({ success: false, error: "Invalid value for: password_min_length." });
    expect(mockUpdateAuthSettings).not.toHaveBeenCalled();
  });

  it("rejects an empty patch and surfaces service errors", async () => {
    mockIsAdmin.mockResolvedValue(true);
    expect(await saveAuthSettings(null, formData({ other: "x" }))).toEqual({
      success: false,
      error: "No settings provided.",
    });

    mockUpdateAuthSettings.mockRejectedValue(new Error("invalid_setting: token_ttl_seconds (60-3600)"));
    expect(
      await saveAuthSettings(null, formData({ setting_token_ttl_seconds: "7200" })),
    ).toEqual({ success: false, error: "invalid_setting: token_ttl_seconds (60-3600)" });
  });
});
