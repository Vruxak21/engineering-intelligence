import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { testModeRefusal } from "../packages/config/src/index.ts";

/**
 * Review R-06: the test seams (EI_TEST_MODE with loopback GitHub and Git origins) send
 * real tokens to plain-HTTP loopback servers, so normal operation must refuse them even
 * when they were left in .env.
 */
const ROOT = resolve(import.meta.dirname, "..");

describe("test mode refusal (R-06)", () => {
  it("honours test mode only for source entry points with NODE_ENV=test", () => {
    const source = "file:///repo/apps/api/src/main.ts";
    const built = "file:///repo/apps/api/dist/main.js";
    const test = { EI_TEST_MODE: "1", NODE_ENV: "test" };
    expect(testModeRefusal({}, built)).toBeNull();
    expect(testModeRefusal({ EI_TEST_MODE: "0" }, built)).toBeNull();
    expect(testModeRefusal(test, source)).toBeNull();
    expect(testModeRefusal(test, built)).toMatch(
      /refused by the built application/,
    );
    // pnpm dev / dev:up load .env and run the source entry points without NODE_ENV=test.
    for (const NODE_ENV of [undefined, "development", "production", "Test"])
      expect(testModeRefusal({ EI_TEST_MODE: "1", NODE_ENV }, source)).toMatch(
        /only when NODE_ENV=test/,
      );
    expect(
      testModeRefusal(
        test,
        "file:///C:/repo/apps/worker/dist/main.js".replace(/\//g, "\\"),
      ),
    ).not.toBeNull();
  });

  it.each(["api", "worker"])(
    "the %s source entry point refuses test mode without NODE_ENV=test (as pnpm dev runs it)",
    (app) => {
      const result = spawnSync(
        process.execPath,
        [resolve(ROOT, `apps/${app}/src/main.ts`)],
        {
          cwd: resolve(ROOT, `apps/${app}`),
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            EI_TEST_MODE: "1",
            EI_TEST_GITHUB_API_ORIGIN: "http://127.0.0.1:9",
            EI_TEST_GIT_REMOTE_ORIGIN: "http://127.0.0.1:9",
            API_PORT: "1",
          },
          encoding: "utf8",
          timeout: 30_000,
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('"reason":"test_mode_refused"');
      expect(result.stdout).not.toContain('"event":"ready"');
      expect(result.stdout).not.toContain('"event":"listening"');
    },
    40_000,
  );
});
