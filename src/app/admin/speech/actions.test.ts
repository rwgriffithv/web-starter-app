import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ isAdmin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/speech-active-profile", () => ({
  setActiveInterruptProfile: vi.fn(),
}));
vi.mock("@/lib/speech-contract", () => ({
  updateSpeechSettings: vi.fn(),
  getSpeechPhraseProfile: vi.fn(),
  putSpeechPhraseProfile: vi.fn(),
  deleteSpeechPhraseProfile: vi.fn(),
  isSpeechProfileId: (value: unknown) =>
    typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value),
  SpeechContractError: class SpeechContractError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "SpeechContractError";
      this.status = status;
    }
  },
}));

import { revalidatePath } from "next/cache";
import { isAdmin } from "@/lib/auth";
import { setActiveInterruptProfile } from "@/lib/speech-active-profile";
import {
  deleteSpeechPhraseProfile,
  getSpeechPhraseProfile,
  putSpeechPhraseProfile,
  SpeechContractError,
  updateSpeechSettings,
} from "@/lib/speech-contract";
import {
  saveOrDeleteSpeechProfile,
  saveSpeechSettings,
  setActiveSpeechProfile,
} from "./actions";

const mockAdmin = vi.mocked(isAdmin);
const mockUpdate = vi.mocked(updateSpeechSettings);
const mockGetProfile = vi.mocked(getSpeechPhraseProfile);
const mockPut = vi.mocked(putSpeechPhraseProfile);
const mockDelete = vi.mocked(deleteSpeechPhraseProfile);
const mockSetActive = vi.mocked(setActiveInterruptProfile);
const mockRevalidate = vi.mocked(revalidatePath);

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    if (Array.isArray(value)) {
      for (const item of value) data.append(key, item);
    } else {
      data.set(key, value);
    }
  }
  return data;
}

describe("saveSpeechSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockUpdate.mockResolvedValue({ settings: {} });
  });

  it("rejects non-admins", async () => {
    mockAdmin.mockResolvedValue(false);
    const result = await saveSpeechSettings(null, form({ setting_tts_speed: "1.1" }));
    expect(result).toEqual({ success: false, error: "Unauthorized." });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("parses the setting batch and revalidates", async () => {
    const result = await saveSpeechSettings(
      null,
      form({ setting_tts_speed: "1.1", setting_max_sessions: "8" }),
    );
    expect(result).toEqual({ success: true });
    expect(mockUpdate).toHaveBeenCalledWith({ tts_speed: 1.1, max_sessions: 8 });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/speech");
  });

  it("rejects a non-finite value and an empty batch", async () => {
    expect(await saveSpeechSettings(null, form({ setting_tts_speed: "NaN" }))).toEqual({
      success: false,
      error: "Every setting needs a finite number.",
    });
    expect(await saveSpeechSettings(null, form({}))).toEqual({
      success: false,
      error: "No settings were submitted.",
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("maps service errors without exposing the raw body", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockUpdate.mockRejectedValueOnce(new SpeechContractError(0, "secret body"));
    expect(await saveSpeechSettings(null, form({ setting_tts_speed: "1.1" }))).toEqual({
      success: false,
      error: "The change may have been applied; refresh or retry.",
    });
    mockUpdate.mockRejectedValueOnce(new SpeechContractError(400, "secret body"));
    expect(await saveSpeechSettings(null, form({ setting_tts_speed: "1.1" }))).toEqual({
      success: false,
      error: "The service rejected these values. Check the ranges.",
    });
    mockUpdate.mockRejectedValueOnce(new SpeechContractError(503, "secret body"));
    expect(await saveSpeechSettings(null, form({ setting_tts_speed: "1.1" }))).toEqual({
      success: false,
      error: "The speech service is unavailable. Try again.",
    });
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret body");
    warn.mockRestore();
  });
});

describe("setActiveSpeechProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockGetProfile.mockResolvedValue({
      id: "stop",
      label: "Stop",
      enabled: true,
      phrases: ["stop"],
    });
  });

  it("rejects non-admins", async () => {
    mockAdmin.mockResolvedValue(false);
    expect(await setActiveSpeechProfile(null, form({ profile_id: "stop" }))).toEqual({
      success: false,
      error: "Unauthorized.",
    });
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("rejects a missing or non-string field instead of treating it as None", async () => {
    expect(await setActiveSpeechProfile(null, form({}))).toEqual({
      success: false,
      error: "Choose a profile or None.",
    });
    const data = new FormData();
    data.append("profile_id", new Blob(["stop"]));
    expect(await setActiveSpeechProfile(null, data)).toEqual({
      success: false,
      error: "Choose a profile or None.",
    });
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockGetProfile).not.toHaveBeenCalled();
  });

  it("writes explicit None and revalidates both pages", async () => {
    expect(await setActiveSpeechProfile(null, form({ profile_id: "  " }))).toEqual({
      success: true,
    });
    expect(mockSetActive).toHaveBeenCalledWith(null);
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/speech");
    expect(mockRevalidate).toHaveBeenCalledWith("/features/speech");
    expect(mockGetProfile).not.toHaveBeenCalled();
  });

  it("rejects an invalid ID without a service call", async () => {
    expect(await setActiveSpeechProfile(null, form({ profile_id: "Bad ID" }))).toEqual({
      success: false,
      error: "The selected profile ID is invalid.",
    });
    expect(mockGetProfile).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("rejects a missing profile without writing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockGetProfile.mockRejectedValueOnce(new SpeechContractError(404, "secret body"));
    expect(await setActiveSpeechProfile(null, form({ profile_id: "stop" }))).toEqual({
      success: false,
      error: "The selected profile no longer exists. Reload and choose another.",
    });
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockRevalidate).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret body");
    warn.mockRestore();
  });

  it("rejects a disabled profile without writing", async () => {
    mockGetProfile.mockResolvedValueOnce({
      id: "stop",
      label: "Stop",
      enabled: false,
      phrases: ["stop"],
    });
    expect(await setActiveSpeechProfile(null, form({ profile_id: "stop" }))).toEqual({
      success: false,
      error: "The selected profile is disabled. Enable it before selecting it.",
    });
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("maps an unavailable service without writing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockGetProfile.mockRejectedValueOnce(new SpeechContractError(503, "secret body"));
    expect(await setActiveSpeechProfile(null, form({ profile_id: "stop" }))).toEqual({
      success: false,
      error: "The speech service is unavailable. Try again.",
    });
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret body");
    warn.mockRestore();
  });

  it("verifies, writes, and revalidates an enabled selection", async () => {
    expect(await setActiveSpeechProfile(null, form({ profile_id: " stop " }))).toEqual({
      success: true,
    });
    expect(mockGetProfile).toHaveBeenCalledWith("stop");
    expect(mockSetActive).toHaveBeenCalledWith("stop");
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/speech");
    expect(mockRevalidate).toHaveBeenCalledWith("/features/speech");
  });

  it("soft-fails a local write error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockSetActive.mockImplementationOnce(() => {
      throw new Error("database unavailable");
    });
    expect(await setActiveSpeechProfile(null, form({ profile_id: "stop" }))).toEqual({
      success: false,
      error: "The active profile could not be saved.",
    });
    expect(warn.mock.calls.flat().join(" ")).not.toContain("database unavailable");
    expect(mockRevalidate).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("saveOrDeleteSpeechProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAdmin.mockResolvedValue(true);
    mockPut.mockResolvedValue({ id: "stop", label: "Stop", enabled: true, phrases: ["stop"] });
    mockDelete.mockResolvedValue();
  });

  it("saves a normalized profile and sends a boolean enabled", async () => {
    const result = await saveOrDeleteSpeechProfile(
      null,
      form({
        intent: "save",
        id: "stop",
        label: "Stop words",
        phrases: ["stop", "", " halt "],
      }),
    );
    expect(result).toEqual({ success: true });
    expect(mockPut).toHaveBeenCalledWith("stop", {
      label: "Stop words",
      enabled: false,
      phrases: ["stop", "halt"],
    });
    expect(mockRevalidate).toHaveBeenCalledWith("/admin/speech");
  });

  it("sends enabled true when the checkbox is on", async () => {
    await saveOrDeleteSpeechProfile(
      null,
      form({ intent: "save", id: "stop", label: "Stop", phrases: "stop", enabled: "on" }),
    );
    expect(mockPut).toHaveBeenCalledWith("stop", {
      label: "Stop",
      enabled: true,
      phrases: ["stop"],
    });
  });

  it("rejects an enabled profile with no phrases and allows a disabled draft", async () => {
    expect(
      await saveOrDeleteSpeechProfile(
        null,
        form({ intent: "save", id: "stop", label: "Stop", phrases: ["", " "], enabled: "on" }),
      ),
    ).toEqual({ success: false, error: "Enabled profiles need at least one phrase." });
    expect(mockPut).not.toHaveBeenCalled();

    expect(
      await saveOrDeleteSpeechProfile(
        null,
        form({ intent: "save", id: "stop", label: "Stop", phrases: ["", " "] }),
      ),
    ).toEqual({ success: true });
    expect(mockPut).toHaveBeenCalledWith("stop", {
      label: "Stop",
      enabled: false,
      phrases: [],
    });
  });

  it("rejects an invalid ID and a missing label", async () => {
    expect(
      await saveOrDeleteSpeechProfile(
        null,
        form({ intent: "save", id: "Bad ID", label: "Stop", phrases: "stop" }),
      ),
    ).toMatchObject({ success: false });
    expect(
      await saveOrDeleteSpeechProfile(
        null,
        form({ intent: "save", id: "stop", label: "", phrases: "stop" }),
      ),
    ).toEqual({ success: false, error: "Label must be 1-64 characters." });
    expect(mockPut).not.toHaveBeenCalled();
  });

  it("deletes and treats 404 as success", async () => {
    expect(
      await saveOrDeleteSpeechProfile(null, form({ intent: "delete", id: "stop" })),
    ).toEqual({ success: true });
    mockDelete.mockRejectedValueOnce(new SpeechContractError(404, "gone"));
    expect(
      await saveOrDeleteSpeechProfile(null, form({ intent: "delete", id: "stop" })),
    ).toEqual({ success: true });
    expect(mockRevalidate).toHaveBeenCalledTimes(2);
  });

  it("rejects deleting with an empty or oversized ID", async () => {
    expect(
      await saveOrDeleteSpeechProfile(null, form({ intent: "delete", id: "  " })),
    ).toEqual({ success: false, error: "Profile ID is required." });
    expect(
      await saveOrDeleteSpeechProfile(null, form({ intent: "delete", id: "a".repeat(129) })),
    ).toEqual({ success: false, error: "Profile ID is too long." });
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it("rejects an unknown intent", async () => {
    expect(
      await saveOrDeleteSpeechProfile(null, form({ intent: "move", id: "stop" })),
    ).toEqual({ success: false, error: "Unknown profile action." });
  });
});
