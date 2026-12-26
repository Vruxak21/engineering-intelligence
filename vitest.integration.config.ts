import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // The infrastructure suite starts real worker processes that also consume the
    // repository queues; suites sharing the isolated database must not run concurrently.
    fileParallelism: false,
    include: [
      "tests/infrastructure.test.ts",
      "tests/ingestion-integration.test.ts",
      "tests/ingestion-pipeline.test.ts",
      "tests/ing002-integration.test.ts",
      "tests/ing002-pipeline.test.ts",
      "tests/ing003-pipeline.test.ts",
      "tests/idx001-pipeline.test.ts",
    ],
  },
});
