import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "server-only": fileURLToPath(
        new URL(
          "./apps/web/node_modules/next/dist/compiled/server-only/empty.js",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    exclude: [
      "tests/infrastructure.test.ts",
      "tests/ingestion-integration.test.ts",
      "tests/ingestion-pipeline.test.ts",
      "tests/ing002-integration.test.ts",
      "tests/ing002-pipeline.test.ts",
      "tests/ing003-pipeline.test.ts",
      "tests/idx001-pipeline.test.ts",
      "tests/web/**",
    ],
  },
});
