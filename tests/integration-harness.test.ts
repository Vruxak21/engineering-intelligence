import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../vitest.integration.config.ts";

/** IDX-001 testing finding T-01: a suite missing from a list is a suite that never runs. */
describe("pnpm test:integration", () => {
  const suites = readdirSync(new URL(".", import.meta.url))
    .filter((name) =>
      /^(infrastructure|.+-(integration|pipeline))\.test\.ts$/u.test(name),
    )
    .map((name) => `tests/${name}`)
    .sort();

  it("runs every database suite", () => {
    const harness = readFileSync(
      new URL("../scripts/infra-integration.mjs", import.meta.url),
      "utf8",
    );
    expect(suites).toContain("tests/idx001-pipeline.test.ts");
    expect(
      [...harness.matchAll(/"(tests\/[^"]+\.test\.ts)"/gu)]
        .map((m) => m[1])
        .sort(),
    ).toEqual(suites);
    expect([...(config.test?.include ?? [])].sort()).toEqual(suites);
  });
});
