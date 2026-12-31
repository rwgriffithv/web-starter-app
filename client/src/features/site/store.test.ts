import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSiteConfig, updateSiteName } from "./api";
import { useSiteStore } from "./store";

vi.mock("./api", () => ({
  fetchSiteConfig: vi.fn<typeof fetchSiteConfig>(),
  updateSiteName: vi.fn<typeof updateSiteName>(),
}));

const fetchConfigMock = vi.mocked(fetchSiteConfig);
const updateSiteNameMock = vi.mocked(updateSiteName);

beforeEach(() => {
  setActivePinia(createPinia());
  fetchConfigMock.mockReset();
  updateSiteNameMock.mockReset();
});

describe("site store", () => {
  it("loads the site configuration and clears prior errors", async () => {
    const store = useSiteStore();
    fetchConfigMock.mockResolvedValueOnce({
      siteName: "Loaded",
      description: "Description",
      speech: { configured: true, managementConfigured: false },
    });
    await store.load();
    expect(store.config.siteName).toBe("Loaded");
    expect(store.error).toBeNull();
    expect(store.loaded).toBe(true);
  });

  it("retains defaults and exposes an error when loading fails", async () => {
    const store = useSiteStore();
    fetchConfigMock.mockRejectedValueOnce(new Error("offline"));
    await store.load();
    expect(store.config.siteName).toBe("WebStarter");
    expect(store.error).toBe("Site configuration is unavailable right now.");
    expect(store.loaded).toBe(true);
  });

  it("updates the site name through the API and store action", async () => {
    const store = useSiteStore();
    fetchConfigMock.mockResolvedValueOnce({
      siteName: "Before",
      description: "Description",
      speech: { configured: false, managementConfigured: false },
    });
    await store.load();
    updateSiteNameMock.mockResolvedValueOnce();
    await store.setSiteName("After");
    expect(updateSiteNameMock).toHaveBeenCalledWith("After");
    expect(store.config.siteName).toBe("After");
  });

  it("preserves state when updating the site name fails", async () => {
    const store = useSiteStore();
    updateSiteNameMock.mockRejectedValueOnce(new Error("rejected"));
    await expect(store.setSiteName("Rejected")).rejects.toThrow("rejected");
    expect(store.config.siteName).toBe("WebStarter");
  });
});
