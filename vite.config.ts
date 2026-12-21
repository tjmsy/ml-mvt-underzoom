import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  root: path.resolve(import.meta.dirname, "demo"),
  resolve: {
    alias: {
      "ml-mvt-underzoom": path.resolve(import.meta.dirname, "src/index.ts"),
    },
  },
  server: {
    port: 5174,
    open: "/",
  },
});
