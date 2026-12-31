import { ref } from "vue";
import { defineStore } from "pinia";
import { fetchSiteConfig, updateSiteName, type SiteConfig } from "./api";

export const useSiteStore = defineStore("site", () => {
  const config = ref<SiteConfig>({
    siteName: "WebStarter",
    description: "",
    speech: { configured: false, managementConfigured: false },
  });
  const loaded = ref(false);
  const error = ref<string | null>(null);

  async function load(): Promise<void> {
    try {
      config.value = await fetchSiteConfig();
      error.value = null;
    } catch {
      // Defaults keep the shell renderable while the app server is unavailable.
      error.value = "Site configuration is unavailable right now.";
    } finally {
      loaded.value = true;
    }
  }

  async function setSiteName(siteName: string): Promise<void> {
    await updateSiteName(siteName);
    config.value = { ...config.value, siteName };
    error.value = null;
  }

  return { config, loaded, error, load, setSiteName };
});
