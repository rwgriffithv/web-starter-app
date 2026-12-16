import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speech-active-profile-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;

const { getDb } = await import("./db");
const {
  getActiveInterruptProfile,
  seedActiveInterruptProfile,
  setActiveInterruptProfile,
  SPEECH_ACTIVE_PROFILE_KEY,
} = await import("./speech-active-profile");

function stored(): string | undefined {
  const row = getDb()
    .prepare("SELECT value FROM site_config WHERE key = ?")
    .get(SPEECH_ACTIVE_PROFILE_KEY) as { value: string } | undefined;
  return row?.value;
}

describe("speech active profile", () => {
  beforeEach(() => {
    getDb().prepare("DELETE FROM site_config WHERE key = ?").run(SPEECH_ACTIVE_PROFILE_KEY);
    vi.clearAllMocks();
  });

  it("reads absent and empty values as no selection", () => {
    expect(getActiveInterruptProfile()).toEqual({ raw: null, id: null });
    setActiveInterruptProfile(null);
    expect(getActiveInterruptProfile()).toEqual({ raw: null, id: null });
  });

  it("reads a valid stored profile and preserves an invalid raw value", () => {
    setActiveInterruptProfile("interrupt");
    expect(getActiveInterruptProfile()).toEqual({ raw: "interrupt", id: "interrupt" });

    getDb()
      .prepare("UPDATE site_config SET value = ? WHERE key = ?")
      .run("Bad ID", SPEECH_ACTIVE_PROFILE_KEY);
    expect(getActiveInterruptProfile()).toEqual({ raw: "Bad ID", id: null });
  });

  it("stores explicit None as an empty value", () => {
    setActiveInterruptProfile("interrupt");
    setActiveInterruptProfile(null);
    expect(stored()).toBe("");
    expect(getActiveInterruptProfile()).toEqual({ raw: null, id: null });
  });

  it("rejects invalid IDs", () => {
    expect(() => setActiveInterruptProfile("Bad ID")).toThrow(/invalid speech interrupt profile/);
    expect(() => setActiveInterruptProfile("")).not.toThrow();
  });

  it("skips seeding when the env is unset", async () => {
    const verify = vi.fn();
    await expect(
      seedActiveInterruptProfile({ envValue: null, verify }),
    ).resolves.toEqual({ status: "skipped", profile: null });
    expect(verify).not.toHaveBeenCalled();
    expect(stored()).toBeUndefined();
  });

  it("seeds a valid env profile only when the key is absent", async () => {
    const verify = vi.fn().mockResolvedValue(undefined);
    await expect(
      seedActiveInterruptProfile({ envValue: " interrupt ", verify }),
    ).resolves.toEqual({ status: "seeded", profile: "interrupt" });
    expect(verify).toHaveBeenCalledWith("interrupt");
    expect(stored()).toBe("interrupt");
  });

  it("never overwrites an existing selection and does not verify the env", async () => {
    setActiveInterruptProfile("existing");
    const verify = vi.fn().mockResolvedValue(undefined);
    await expect(
      seedActiveInterruptProfile({ envValue: "interrupt", verify }),
    ).resolves.toEqual({ status: "existing", profile: "existing" });
    expect(verify).not.toHaveBeenCalled();
    expect(stored()).toBe("existing");
  });

  it("treats an explicit None as existing and does not verify the env", async () => {
    setActiveInterruptProfile(null);
    const verify = vi.fn().mockResolvedValue(undefined);
    await expect(
      seedActiveInterruptProfile({ envValue: "interrupt", verify }),
    ).resolves.toEqual({ status: "existing", profile: null });
    expect(verify).not.toHaveBeenCalled();
    expect(stored()).toBe("");
  });

  it("reports the concurrent winner without overwriting it", async () => {
    const verify = vi.fn(async () => {
      getDb()
        .prepare("INSERT INTO site_config (key, value) VALUES (?, ?)")
        .run(SPEECH_ACTIVE_PROFILE_KEY, "concurrent");
    });
    await expect(
      seedActiveInterruptProfile({ envValue: "interrupt", verify }),
    ).resolves.toEqual({ status: "existing", profile: "concurrent" });
    expect(stored()).toBe("concurrent");
  });

  it("fails on an invalid env without writing", async () => {
    const verify = vi.fn().mockResolvedValue(undefined);
    await expect(
      seedActiveInterruptProfile({ envValue: "Bad ID", verify }),
    ).rejects.toThrow(/invalid SPEECH_INTERRUPT_PROFILE/);
    expect(verify).not.toHaveBeenCalled();
    expect(stored()).toBeUndefined();
  });

  it("fails when verification rejects and writes nothing", async () => {
    const verify = vi.fn().mockRejectedValue(new Error("not found"));
    await expect(
      seedActiveInterruptProfile({ envValue: "interrupt", verify }),
    ).rejects.toThrow("not found");
    expect(stored()).toBeUndefined();
  });
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});
