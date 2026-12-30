import path from "node:path";
import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { LOCAL_DEV_PORTS } from "../scripts/dev-defaults.mjs";

const clientRoot = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig(() => {
  const appPort = process.env.APP_VITE_PORT?.trim() || String(LOCAL_DEV_PORTS.vite);
  const serverPort = process.env.APP_SERVER_PORT?.trim() || String(LOCAL_DEV_PORTS.appServer);
  const mediaServiceUrl = process.env.MEDIA_SERVICE_URL?.trim();
  const cacheDir =
    process.env.VITE_CACHE_DIR?.trim() ||
    (process.env.E2E === "1"
      ? path.join(projectRoot, ".cache/e2e/vite")
      : path.join(projectRoot, "node_modules/.vite"));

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
    root: clientRoot,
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
      outDir: path.join(projectRoot, "dist"),
      emptyOutDir: true,
    },
  };
});
