import { ref } from "vue";
import { defineStore } from "pinia";
import { fetchSiteConfig, type SiteConfig } from "./api";

export const useSiteStore = defineStore("site", () => {
  const config = ref<SiteConfig>({
    siteName: "WebStarter",
    description: "",
    speech: { configured: false, managementConfigured: false },
  });
  const loaded = ref(false);

  async function load(): Promise<void> {
    try {
      config.value = await fetchSiteConfig();
    } catch {
      // Defaults keep the shell renderable while the app server is unavailable.
    } finally {
      loaded.value = true;
    }
  }

  return { config, loaded, load };
});
