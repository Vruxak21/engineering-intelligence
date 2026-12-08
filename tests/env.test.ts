import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { apiPort } from "../apps/api/src/env.ts";

it("defaults the API port only when absent", () =>
  expect(apiPort({})).toBe(3001));
it.each(["1", "3002", "65535"])("accepts decimal port %s", (value) =>
  expect(apiPort({ API_PORT: value })).toBe(Number(value)),
);
it.each(["", "0", "65536", "1.5", "2e2", " 80", "-2", "credential-sentinel"])(
  "rejects invalid API port %j",
  (value) => {
    expect(() => apiPort({ API_PORT: value })).toThrow(
      /^API_PORT must be a decimal integer between 1 and 65535$/,
    );
  },
);
it.each(["", "0", "65536", "credential-sentinel"])(
  "rejects invalid WEB_PORT before starting Next",
  (value) => {
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../scripts/web.mjs", import.meta.url)), "dev"],
      {
        env: { ...process.env, WEB_PORT: value },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      "WEB_PORT must be a decimal integer between 1 and 65535",
    );
  },
);
