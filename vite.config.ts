import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const appPort = env.APP_VITE_PORT || "3000";
  const serverPort = env.APP_SERVER_PORT || "3001";
  const mediaServiceUrl = env.MEDIA_SERVICE_URL;
  const cacheDir =
    env.VITE_CACHE_DIR || (env.E2E === "1" ? ".cache/e2e/vite" : "node_modules/.vite");

  const proxy: Record<string, string | { target: string; changeOrigin: boolean; ws?: boolean }> = {
    "/api": {
      target: `http://127.0.0.1:${serverPort}`,
      changeOrigin: false,
    },
  };
  if (mediaServiceUrl) {
    proxy["/media"] = {
      target: mediaServiceUrl,
      changeOrigin: false,
    };
  }

  return {
    plugins: [vue()],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    cacheDir,
    server: {
      port: Number(appPort),
      strictPort: true,
      proxy,
    },
    preview: {
      port: Number(appPort),
      strictPort: true,
      proxy,
    },
    build: {
      outDir: "dist",
    },
  };
});
