import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchAdminSettings } from "./api";

function mockJson(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn<typeof fetch>(async () => {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("admin settings API", () => {
  it("parses the PostgreSQL settings response without databasePath", async () => {
    const fetchMock = mockJson({
      success: true,
      data: { siteName: "ContractApp" },
    });
    await expect(fetchAdminSettings()).resolves.toEqual({ siteName: "ContractApp" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/admin/settings");
    expect(JSON.stringify(await fetchAdminSettings())).not.toContain("databasePath");
  });

  it("accepts a response that still has only siteName and ignores unknown fields", async () => {
    mockJson({ success: true, data: { siteName: "Name", databasePath: "/legacy/path" } });
    const parsed = await fetchAdminSettings();
    expect(parsed).toEqual({ siteName: "Name" });
    expect("databasePath" in parsed).toBe(false);
  });

  it("rejects a response missing siteName", async () => {
    mockJson({ success: true, data: { databasePath: "/legacy/path" } });
    await expect(fetchAdminSettings()).rejects.toMatchObject({ code: "invalid_response" });
  });
});
