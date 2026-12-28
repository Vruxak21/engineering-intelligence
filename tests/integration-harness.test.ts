import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  INTEGRATION_GROUPS,
  selectSuites,
} from "../scripts/integration-groups.mjs";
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
    expect(suites).toContain("tests/idx001-pipeline.test.ts");
    // Sorted, not as a set: a suite in two groups would run twice.
    expect(selectSuites([]).sort()).toEqual(suites);
    expect([...(config.test?.include ?? [])].sort()).toEqual(suites);
  });

  it("runs one group, and refuses anything else before it starts a database", () => {
    expect(selectSuites(["--group", "code-index"])).toEqual([
      "tests/idx001-pipeline.test.ts",
    ]);
    for (const args of [
      ["--group"],
      ["--group", "missing"],
      ["--group", "toString"],
      ["core"],
      ["--group", "core", "local-import"],
    ])
      expect(() => selectSuites(args)).toThrow("Usage: pnpm test:integration");
  });

  it("has a CI job for every group", () => {
    const workflow = readFileSync(
      new URL("../.github/workflows/quality.yml", import.meta.url),
      "utf8",
    );
    const listed = /^ +group: \[(.+)\]$/mu.exec(workflow)?.[1]?.split(", ");
    expect(listed).toEqual(Object.keys(INTEGRATION_GROUPS));
  });
});
