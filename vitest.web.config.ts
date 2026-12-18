import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/web", import.meta.url)),
      react: fileURLToPath(
        new URL("./apps/web/node_modules/react", import.meta.url),
      ),
      "react-dom": fileURLToPath(
        new URL("./apps/web/node_modules/react-dom", import.meta.url),
      ),
      next: fileURLToPath(
        new URL("./apps/web/node_modules/next", import.meta.url),
      ),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/web/setup.ts"],
    include: ["tests/web/**/*.test.{ts,tsx}"],
  },
});
