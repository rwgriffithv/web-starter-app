import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  root: projectRoot,
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    include: [
      "client/src/**/*.test.ts",
      "client/src/**/*.test.vue",
      "e2e/support/**/*.test.ts",
      "scripts/**/*.test.mjs",
    ],
    globals: true,
  },
});
