import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDirectory = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
  build: {
    target: "es2022",
    outDir: "dist",
    rollupOptions: {
      input: {
        testUi: resolve(rootDirectory, "index.html"),
        formal: resolve(rootDirectory, "formal.html"),
      },
    },
  },
});
